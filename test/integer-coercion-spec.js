'use strict'

/* eslint no-undef:0 */

const assert = require('assert')

const entity = require('../src')
const EntityError = require('../src/entity-error')

// An integer property is coerced when a value enters the record, so hooks
// and validations already see a number. Each dialect keeps storing exactly
// what it stored before for every value it accepted; a value it never
// stored is refused with an EntityError naming the property.
//
// The expectations below were measured on 7.3.4, before the coercion
// existed, with both drivers binding the value as they do today:
// - postgres sends text and the server parses it as an integer;
// - mssql binds an int parameter, which converts with Number() and drops
//   the fraction.
// `ENTITY` = refused by the library, `DB` = left to the database, which
// refuses it.
const ENTITY = {refused: 'entity'}
const DB = {refused: 'db'}

const cases = [
  ['empty string', '', {postgres: ENTITY, mssql: 0}],
  ['blank string', '   ', {postgres: ENTITY, mssql: 0}],
  ["' 12 '", ' 12 ', {postgres: 12, mssql: 12}],
  ["'12'", '12', {postgres: 12, mssql: 12}],
  ["'+12'", '+12', {postgres: 12, mssql: 12}],
  ["'-12'", '-12', {postgres: -12, mssql: -12}],
  ["'007'", '007', {postgres: 7, mssql: 7}],
  ["'-0'", '-0', {postgres: 0, mssql: 0}],
  ["'\\t12\\n'", '\t12\n', {postgres: 12, mssql: 12}],
  ["'12.0'", '12.0', {postgres: ENTITY, mssql: 12}],
  ["'12.5'", '12.5', {postgres: ENTITY, mssql: 12}],
  ['12', 12, {postgres: 12, mssql: 12}],
  ['12.5', 12.5, {postgres: ENTITY, mssql: 12}],
  ['-12.5', -12.5, {postgres: ENTITY, mssql: -12}],
  ["'1e3'", '1e3', {postgres: ENTITY, mssql: 1000}],
  ['1e3', 1e3, {postgres: 1000, mssql: 1000}],
  ['true', true, {postgres: ENTITY, mssql: 1}],
  ['false', false, {postgres: ENTITY, mssql: 0}],
  ["'0x1F'", '0x1F', {postgres: 31, mssql: 31}],
  ["'1_000'", '1_000', {postgres: 1000, mssql: ENTITY}],
  ["'abc'", 'abc', {postgres: ENTITY, mssql: ENTITY}],
  ["'12abc'", '12abc', {postgres: ENTITY, mssql: ENTITY}],
  ['[]', [], {postgres: ENTITY, mssql: 0}],
  ['{}', {}, {postgres: ENTITY, mssql: ENTITY}],
  ['NaN', NaN, {postgres: ENTITY, mssql: ENTITY}],
  ['Infinity', Infinity, {postgres: ENTITY, mssql: ENTITY}],
  ['2147483648', 2147483648, {postgres: DB, mssql: ENTITY}],
  [
    "'9007199254740993'",
    '9007199254740993',
    {postgres: ENTITY, mssql: ENTITY}
  ]
]

module.exports = function (options) {
  const rowsOf = res =>
    res.length !== undefined ? res : res.recordset

  describe('integer properties', function () {
    let db
    let table
    let id = 0
    const seen = []

    const storedOf = (column, rowId) =>
      db
        .query(`SELECT ${column} FROM int_coerce WHERE id = ${rowId}`)
        .then(res => rowsOf(res)[0][column])

    before(function () {
      db = options.db
      return db
        .execute(
          'CREATE TABLE int_coerce ' +
            '(id integer primary key, n integer, m integer, b bigint)'
        )
        .then(function () {
          const def = entity('int_coerce', {
            properties: {
              id: {type: 'integer', primaryKey: true},
              n: {type: 'integer'},
              m: {type: ['integer', 'null']},
              b: {type: 'integer'}
            }
          })
          def.beforeSave(function () {
            seen.push({n: this.n, m: this.m})
          })
          def.setDialect(db.dialect)
          table = def.new(db)
        })
    })

    after(function () {
      return db.execute('DROP TABLE int_coerce')
    })

    const check = (column, value, expected) => {
      const write = (rowId, op) =>
        op === 'create'
          ? table.create({id: rowId, [column]: value})
          : table
              .create({id: rowId})
              .then(() => table.update({[column]: value}, rowId))
      return ['create', 'update'].reduce(
        (chain, op) =>
          chain.then(() => {
            const rowId = ++id
            return write(rowId, op).then(
              () => {
                assert(
                  !expected.refused,
                  `${op} should have been refused`
                )
                return storedOf(column, rowId).then(stored =>
                  assert.strictEqual(stored, expected, op)
                )
              },
              err => {
                if (!expected.refused) {
                  throw err
                }
                if (expected.refused === 'entity') {
                  assert(
                    err instanceof EntityError,
                    `${op}: expected an EntityError, got: ${err.message}`
                  )
                  assert(
                    (err.errors || []).some(e => e.path === column),
                    `${op}: the error should name ${column}`
                  )
                }
              }
            )
          }),
        Promise.resolve()
      )
    }

    cases.forEach(([label, value, byDialect]) => {
      for (const [column, kind] of [
        ['n', 'integer'],
        ['m', "['integer', 'null']"]
      ]) {
        it(`${kind} ${label}`, function () {
          return check(column, value, byDialect[db.dialect])
        })
      }
    })

    it('hooks see the coerced value on create and update', function () {
      seen.length = 0
      const rowId = ++id
      return table
        .create({id: rowId, n: '12', m: ' 7 '})
        .then(() => table.update({n: '13', m: '8'}, rowId))
        .then(() => {
          assert.deepStrictEqual(seen, [
            {n: 12, m: 7},
            {n: 13, m: 8}
          ])
        })
    })

    it('coerces and refuses on instance assignment', function () {
      const instance = table.createInstance({id: ++id, n: '12'})
      assert.strictEqual(instance.n, 12)
      instance.n = '13'
      assert.strictEqual(instance.n, 13)
      assert.throws(
        () => {
          instance.n = 'abc'
        },
        err =>
          err instanceof EntityError && err.errors[0].path === 'n'
      )
      assert.strictEqual(instance.n, 13)
    })

    // both drivers return a bigint as a string
    it('keeps the values read from the database as they come', function () {
      const rowId = ++id
      return db
        .execute(
          `INSERT INTO int_coerce (id, n, b) VALUES (${rowId}, 5, 6)`
        )
        .then(() => table.fetch({where: {id: rowId}}))
        .then(([record]) => {
          assert.strictEqual(record.n, 5)
          assert.strictEqual(record.b, '6')
        })
    })
  })
}
