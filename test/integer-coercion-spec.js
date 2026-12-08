'use strict'

/* eslint no-undef:0 */

const assert = require('assert')

const entity = require('../src')
const EntityError = require('../src/entity-error')

// An integer property sent as a decimal integer string is coerced to a
// number when it enters the record, so hooks and validations see that
// number. Nothing else changes for a write that worked before:
// - a blank string is left as it comes, on both dialects;
// - mssql coerces nothing else and refuses nothing: the driver keeps
//   doing what it did, same value stored and same error;
// - postgres keeps numbers as they come, and a digit string beyond the
//   safe integers stays a string, for a bigint column; anything else it
//   refused anyway is refused by the library, with an EntityError naming
//   the property.
//
// The stored values below were measured on 7.3.4, before the coercion
// existed: postgres sends text and the server parses it; mssql binds
// `type: 'integer'` as an int parameter, which converts with Number() and
// drops the fraction, and a list of types, like ['integer', 'null'], as
// text the server converts (`mssqlList`), left exactly as it was.
// `ENTITY` = refused by the library, `DB` = refused by the database or
// the driver, as before.
const ENTITY = {refused: 'entity'}
const DB = {refused: 'db'}

// the values mssql stored for ['integer', 'null'] on an int column;
// every other input was refused there
const mssqlList = {
  '': 0,
  '   ': 0,
  ' 12 ': 12,
  12: 12,
  '+12': 12,
  '-12': -12,
  '007': 7,
  '-0': 0
}

const cases = [
  ['empty string', '', {postgres: DB, mssql: 0}],
  ['blank string', '   ', {postgres: DB, mssql: 0}],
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
  ["'0x1F'", '0x1F', {postgres: ENTITY, mssql: 31}],
  ["'1_000'", '1_000', {postgres: ENTITY, mssql: DB}],
  ["'abc'", 'abc', {postgres: ENTITY, mssql: DB}],
  ["'12abc'", '12abc', {postgres: ENTITY, mssql: DB}],
  ['[]', [], {postgres: ENTITY, mssql: 0}],
  ['{}', {}, {postgres: ENTITY, mssql: DB}],
  ['NaN', NaN, {postgres: ENTITY, mssql: DB}],
  ['Infinity', Infinity, {postgres: ENTITY, mssql: DB}],
  ['2147483648', 2147483648, {postgres: DB, mssql: DB}],
  ["'9007199254740993'", '9007199254740993', {postgres: DB, mssql: DB}]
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
            '(id integer primary key, n integer, m integer, b bigint, ' +
            'mb bigint, mn numeric(12, 0))'
        )
        .then(function () {
          const def = entity('int_coerce', {
            properties: {
              id: {type: 'integer', primaryKey: true},
              n: {type: 'integer'},
              m: {type: ['integer', 'null']},
              b: {type: 'integer'},
              mb: {type: ['integer', 'null']},
              mn: {type: ['integer', 'null']}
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
                } else {
                  assert(
                    !(err instanceof EntityError),
                    `${op}: expected the database to refuse it, got: ` +
                      err.message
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
          const listed =
            typeof value === 'string' &&
            Object.prototype.hasOwnProperty.call(mssqlList, value)
          const expected =
            column === 'm' && db.dialect === 'mssql'
              ? listed
                ? mssqlList[value]
                : DB
              : byDialect[db.dialect]
          return check(column, value, expected)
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
          // mssql leaves a list of types as it comes
          const list = db.dialect === 'mssql'
          assert.deepStrictEqual(seen, [
            {n: 12, m: list ? ' 7 ' : 7},
            {n: 13, m: list ? '8' : 8}
          ])
        })
    })

    // what a hook sees for the value sent, on each dialect
    for (const [label, value, byDialect] of [
      ["''", '', {postgres: '', mssql: ''}],
      ["'   '", '   ', {postgres: '   ', mssql: '   '}],
      ['true', true, {mssql: true}],
      ['12.5', 12.5, {mssql: 12.5}],
      ["'12.5'", '12.5', {mssql: '12.5'}],
      ["'1e3'", '1e3', {mssql: '1e3'}],
      ["' 12 '", ' 12 ', {postgres: 12, mssql: 12}]
    ]) {
      it(`a hook sees ${label} as it was sent, unless it is a decimal integer`, function () {
        if (!(db.dialect in byDialect)) {
          return
        }
        seen.length = 0
        return table
          .create({id: ++id, n: value})
          .catch(() => {})
          .then(() => {
            assert.strictEqual(seen.length, 1, 'the hook should run')
            assert.strictEqual(seen[0].n, byDialect[db.dialect])
          })
      })
    }

    it('coerces on instance assignment', function () {
      const instance = table.createInstance({id: ++id, n: '12'})
      assert.strictEqual(instance.n, 12)
      instance.n = '13'
      assert.strictEqual(instance.n, 13)
      if (db.dialect === 'mssql') {
        instance.n = 'abc'
        assert.strictEqual(instance.n, 'abc')
        return
      }
      assert.throws(
        () => {
          instance.n = 'abc'
        },
        err =>
          err instanceof EntityError && err.errors[0].path === 'n'
      )
      assert.strictEqual(instance.n, 13)
    })

    // stored values read back as text: both drivers return a bigint as a
    // string, and the result is compared with what 7.3.4 stored
    const storedText = (column, value) => {
      const rowId = ++id
      return table
        .create({id: rowId, [column]: value})
        .then(() => storedOf(column, rowId))
        .then(stored => String(stored), err => err)
    }

    it('keeps a list-typed integer beyond int on a bigint column', function () {
      return storedText('mb', '3000000000').then(stored =>
        assert.strictEqual(stored, '3000000000')
      )
    })

    it('keeps the rounding of a list-typed integer on a numeric column', function () {
      return storedText('mn', '1.9').then(stored => {
        if (db.dialect === 'mssql') {
          assert.strictEqual(stored, '2')
        } else {
          assert(stored instanceof EntityError, String(stored))
        }
      })
    })

    it('keeps integers beyond the safe range on a bigint column', function () {
      const expected =
        db.dialect === 'postgres'
          ? ['9007199254740993', '9007199254740993', '1152921504606847000']
          : null
      return Promise.all([
        storedText('b', '9007199254740993'),
        storedText('b', BigInt('9007199254740993')),
        storedText('b', 2 ** 60)
      ]).then(stored => {
        if (expected) {
          assert.deepStrictEqual(stored, expected)
        } else {
          stored.forEach(err => assert(err instanceof Error, err))
        }
      })
    })

    // mssql binds the integer property as int, which refused it before
    it('saves a record read with a bigint beyond the safe range', function () {
      const rowId = ++id
      return db
        .execute(
          'INSERT INTO int_coerce (id, n, b) ' +
            `VALUES (${rowId}, 1, 9007199254740993)`
        )
        .then(() => table.fetch({where: {id: rowId}}))
        .then(([record]) =>
          table.update({n: 2, b: record.b}, rowId).then(
            () => assert.strictEqual(db.dialect, 'postgres'),
            err => {
              if (db.dialect === 'postgres') {
                throw err
              }
            }
          )
        )
        .then(() => storedOf('b', rowId))
        .then(stored =>
          assert.strictEqual(String(stored), '9007199254740993')
        )
    })

    // both drivers return a bigint as a string
    // mssql stored it on update, and create threw inside the library
    it('creates an integer sent in an array as update does', function () {
      return storedText('n', [7]).then(stored => {
        if (db.dialect === 'mssql') {
          assert.strictEqual(stored, '7')
        } else {
          assert(stored instanceof EntityError, String(stored))
        }
      })
    })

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
