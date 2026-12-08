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

  // The insert and the update leave an auto-increment property to the
  // database, so a value sent for it is never written. A new record's is
  // left as it comes, as in 7.3.4; otherwise it is coerced when the
  // dialect takes it as an integer and left as it comes when not, and
  // key matching decides what happens to that record: a value that is
  // not an integer names no stored row.
  describe('auto-increment integer properties', function () {
    let db
    let table
    const tables = ['ai_child', 'ai_parent']

    const rowOf = (name, rowId) =>
      db
        .query(`SELECT * FROM ${name} WHERE id = ${rowId}`)
        .then(res => rowsOf(res)[0])

    before(function () {
      db = options.db
      const key =
        db.dialect === 'mssql'
          ? 'id integer identity(1, 1) primary key'
          : 'id serial primary key'
      return db
        .execute(`CREATE TABLE ai_parent (${key}, name varchar(30))`)
        .then(() =>
          db.execute(
            `CREATE TABLE ai_child (${key}, parent_id integer, ` +
              'name varchar(30))'
          )
        )
        .then(function () {
          const name = {type: 'string', maxLength: 30}
          const def = entity(
            'ai_parent',
            {
              properties: {
                id: {
                  type: 'integer',
                  autoIncrement: true,
                  primaryKey: true
                },
                name
              }
            },
            {dialect: db.dialect}
          )
          def.hasMany('ai_child as children', {
            properties: {
              id: {
                type: 'integer',
                autoIncrement: true,
                primaryKey: true
              },
              parent_id: {type: 'integer', $ref: 'ai_parent'},
              name
            }
          })
          table = def.new(db)
        })
    })

    after(function () {
      return tables.reduce(
        (chain, name) =>
          chain.then(() => db.execute(`DROP TABLE ${name}`)),
        Promise.resolve()
      )
    })

    // the stored row carries the id the database generated, which is
    // the one the created record returns
    const createdWithDatabaseId = (sent, name) =>
      table.create({id: sent, name}).then(record => {
        assert.strictEqual(typeof record.id, 'number')
        assert.notStrictEqual(record.id, sent)
        return rowOf('ai_parent', record.id).then(row => {
          assert(row, 'the row should be stored')
          assert.strictEqual(row.name, name)
          return record
        })
      })

    it('creates a record whose auto-increment value is not an integer', function () {
      return createdWithDatabaseId('CC999', 'not an integer')
    })

    it('creates a record whose auto-increment value is a decimal string, with the id of the database', function () {
      return createdWithDatabaseId('777777', 'decimal string').then(
        record => assert.notStrictEqual(record.id, 777777)
      )
    })

    it('creates the children of a new record whose auto-increment values are not integers', function () {
      return table
        .create({
          name: 'with children',
          children: [
            {id: 'X1', name: 'c1'},
            {id: 'X2', name: 'c2'}
          ]
        })
        .then(record => {
          assert.strictEqual(record.children.length, 2)
          return Promise.all(
            record.children.map(child => {
              assert.strictEqual(typeof child.id, 'number')
              return rowOf('ai_child', child.id).then(row => {
                assert(row, 'the child row should be stored')
                assert.strictEqual(row.parent_id, record.id)
              })
            })
          )
        })
    })

    it('builds and saves a new instance whose auto-increment value is not an integer', function () {
      const instance = table.createInstance({
        id: 'CC998',
        name: 'instance'
      })
      assert.strictEqual(instance.id, 'CC998')
      instance.id = 'CC997'
      assert.strictEqual(instance.id, 'CC997')
      return instance
        .save()
        .then(() =>
          db
            .query("SELECT id FROM ai_parent WHERE name = 'instance'")
            .then(res => assert.strictEqual(rowsOf(res).length, 1))
        )
    })

    // a stored parent with one stored child
    const storedParent = name =>
      table.create({name, children: [{name: 'stored child'}]})

    const snapshot = () =>
      tables.reduce(
        (chain, name) =>
          chain.then(all =>
            db
              .query(`SELECT * FROM ${name} ORDER BY id`)
              .then(res => Object.assign(all, {[name]: rowsOf(res)}))
          ),
        Promise.resolve({})
      )

    // the update runs once the tables were read
    const expectRefusal = (update, type, message) =>
      snapshot().then(before =>
        update().then(
          () => {
            throw new Error('the update should have been refused')
          },
          err => {
            assert(
              err instanceof EntityError,
              'expected an EntityError, got: ' + err.message
            )
            assert.strictEqual(err.type, type, err.message)
            assert(message.test(err.message), err.message)
            return snapshot().then(after =>
              assert.deepStrictEqual(after, before)
            )
          }
        )
      )

    it('creates a child added by an update with a non-integer auto-increment value and no foreign key', function () {
      return storedParent('add child').then(record => {
        const stored = record.children[0]
        return table
          .update(
            {
              id: record.id,
              name: 'add child',
              children: [
                {id: stored.id, parent_id: record.id, name: 'kept'},
                {id: 'X3', name: 'added'}
              ]
            },
            record.id
          )
          .then(() =>
            db.query(
              `SELECT * FROM ai_child WHERE parent_id = ${record.id} ` +
                'ORDER BY id'
            )
          )
          .then(res => {
            const rows = rowsOf(res)
            assert.deepStrictEqual(
              rows.map(row => row.name),
              ['kept', 'added']
            )
            assert.strictEqual(rows[0].id, stored.id)
            assert.strictEqual(typeof rows[1].id, 'number')
            assert(rows[1].id > stored.id)
          })
      })
    })

    it('refuses a child of a stored record that has its foreign key and a non-integer auto-increment value', function () {
      return storedParent('no previous data').then(record =>
        expectRefusal(
          () =>
            table.update(
              {
                id: record.id,
                name: 'no previous data',
                children: [
                  {id: 'X3', parent_id: record.id, name: 'x'}
                ]
              },
              record.id
            ),
          'InvalidData',
          /in association children has no previous data/
        )
      )
    })

    it('refuses an update whose auto-increment key is not an integer, as it does not match the stored one', function () {
      return storedParent('stored').then(record =>
        expectRefusal(
          () =>
            table.update({id: 'CC999', name: 'changed'}, record.id),
          'InvalidData',
          /^Primary key of ai_parent does not match the stored record$/
        )
      )
    })

    it('takes a non-integer auto-increment value on a stored instance, and refuses to save it as it does not match the stored key', function () {
      return storedParent('stored instance')
        .then(record => table.fetch({where: {id: record.id}}))
        .then(([instance]) => {
          instance.id = 'CC999'
          assert.strictEqual(instance.id, 'CC999')
          return expectRefusal(
            () => instance.save(),
            'InvalidData',
            /^Primary key of ai_parent does not match the stored record$/
          )
        })
    })

    it('updates a stored child whose auto-increment key is sent as a decimal string', function () {
      return storedParent('edit child').then(record => {
        const stored = record.children[0]
        return table
          .update(
            {
              id: record.id,
              name: 'edit child',
              children: [
                {
                  id: String(stored.id),
                  parent_id: record.id,
                  name: 'edited'
                }
              ]
            },
            record.id
          )
          .then(() =>
            db.query(
              `SELECT * FROM ai_child WHERE parent_id = ${record.id}`
            )
          )
          .then(res => {
            const rows = rowsOf(res)
            assert.strictEqual(rows.length, 1)
            assert.strictEqual(rows[0].id, stored.id)
            assert.strictEqual(rows[0].name, 'edited')
          })
      })
    })
  })
}
