'use strict'

/* eslint no-undef:0 */

const assert = require('assert')

const entity = require('../src')
const EntityError = require('../src/entity-error')

// An update writes a tree of rows: the parent, then each association
// diffed against what is stored for that parent. Every row it writes must
// be one the stored record reaches - the parent by its stored key, a child
// by its key among the stored children of that association of that parent,
// at every depth. These specs pin that, plus the cases that keep working:
// adding, changing and removing children of the parent itself.
//
// Asserted with raw SQL snapshots of every table, so "refused" also proves
// that no other row changed.
module.exports = function (options) {
  const tables = [
    'ak_parent',
    'ak_item',
    'ak_detail',
    'ak_note',
    'ak_profile'
  ]
  const rowsOf = res =>
    res.length !== undefined ? res : res.recordset

  describe('association keys on update', function () {
    let db
    let table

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

    const rowOf = (name, id) =>
      db
        .query(`SELECT * FROM ${name} WHERE id = ${id}`)
        .then(res => rowsOf(res)[0])

    const expectRefusal = (promise, type) =>
      snapshot().then(before =>
        promise.then(
          () => {
            throw new Error('the update should have been refused')
          },
          err => {
            assert(
              err instanceof EntityError,
              'expected an EntityError, got: ' + err.message
            )
            if (type) {
              assert.strictEqual(err.type, type, err.message)
            }
            return snapshot().then(after =>
              assert.deepStrictEqual(after, before)
            )
          }
        )
      )

    before(function () {
      db = options.db
      const parentFk = 'parent_id integer'
      const ddl = [
        'CREATE TABLE ak_parent (id integer primary key, name varchar(30))',
        `CREATE TABLE ak_item (id integer primary key, ${parentFk}, name varchar(30))`,
        'CREATE TABLE ak_detail (id integer primary key, item_id integer, name varchar(30))',
        `CREATE TABLE ak_note (id integer primary key, ${parentFk}, name varchar(30))`,
        `CREATE TABLE ak_profile (id integer primary key, ${parentFk}, name varchar(30))`
      ]
      return ddl
        .reduce(
          (chain, sql) => chain.then(() => db.execute(sql)),
          Promise.resolve()
        )
        .then(function () {
          const name = {type: 'string', maxLength: 30}
          // the dialect is given up front: setDialect() does not reach
          // associations that are already declared
          const def = entity(
            'ak_parent',
            {
              properties: {
                id: {type: 'integer', primaryKey: true},
                name
              }
            },
            {dialect: db.dialect}
          )
          const items = def.hasMany('ak_item as items', {
            properties: {
              id: {type: 'integer', primaryKey: true},
              parent_id: {type: 'integer', $ref: 'ak_parent'},
              name
            }
          })
          items.hasMany('ak_detail as details', {
            properties: {
              id: {type: 'integer', primaryKey: true},
              item_id: {type: 'integer', $ref: 'ak_item'},
              name
            }
          })
          def.hasMany('ak_note as notes', {
            properties: {
              id: {type: 'integer', primaryKey: true},
              parent_id: {type: 'integer', $ref: 'ak_parent'},
              name
            }
          })
          // lets a spec change the key after the stored one was checked
          def.beforeUpdate(function (options) {
            if (options && options.moveTo) {
              this.id = options.moveTo
            }
          })
          def.hasOne('ak_profile as profile', {
            properties: {
              id: {type: 'integer', primaryKey: true},
              parent_id: {type: 'integer', $ref: 'ak_parent'},
              name
            }
          })
          table = def.new(db)
        })
    })

    // parent 1: items 11 (detail 111) and 12, note 11, profile 101
    // parent 2: item 21 (detail 211), note 21, profile 201
    // parent 3: nothing
    beforeEach(function () {
      const rows = [
        "INSERT INTO ak_parent VALUES (1, 'p1')",
        "INSERT INTO ak_parent VALUES (2, 'p2')",
        "INSERT INTO ak_parent VALUES (3, 'p3')",
        "INSERT INTO ak_item VALUES (11, 1, 'i11')",
        "INSERT INTO ak_item VALUES (12, 1, 'i12')",
        "INSERT INTO ak_item VALUES (21, 2, 'i21')",
        "INSERT INTO ak_detail VALUES (111, 11, 'd111')",
        "INSERT INTO ak_detail VALUES (211, 21, 'd211')",
        "INSERT INTO ak_note VALUES (11, 1, 'n11')",
        "INSERT INTO ak_note VALUES (21, 2, 'n21')",
        "INSERT INTO ak_profile VALUES (101, 1, 'pf101')",
        "INSERT INTO ak_profile VALUES (201, 2, 'pf201')"
      ]
      return tables
        .map(name => `DELETE FROM ${name}`)
        .concat(rows)
        .reduce(
          (chain, sql) => chain.then(() => db.execute(sql)),
          Promise.resolve()
        )
    })

    after(function () {
      return tables.reduce(
        (chain, name) =>
          chain.then(() => db.execute(`DROP TABLE ${name}`)),
        Promise.resolve()
      )
    })

    it('refuses a hasOne child that is not the stored child of the parent', function () {
      return expectRefusal(
        table.update(
          {id: 1, profile: {id: 201, parent_id: 1, name: 'changed'}},
          1
        ),
        'InvalidData'
      )
    })

    it('refuses a hasOne child when the parent has no stored child', function () {
      return expectRefusal(
        table.update(
          {id: 3, profile: {id: 201, parent_id: 3, name: 'changed'}},
          3
        ),
        'InvalidData'
      )
    })

    it('refuses a hasMany child when the parent has no stored children', function () {
      return expectRefusal(
        table.update(
          {id: 3, notes: [{id: 21, parent_id: 3, name: 'changed'}]},
          3
        ),
        'InvalidData'
      )
    })

    it('refuses a hasMany child whose key is not among the stored children', function () {
      return expectRefusal(
        table.update(
          {
            id: 1,
            notes: [
              {id: 11, parent_id: 1, name: 'n11'},
              {id: 21, parent_id: 1, name: 'changed'}
            ]
          },
          1
        ),
        'InvalidData'
      )
    })

    it('refuses a grandchild whose key is not among the stored grandchildren', function () {
      return expectRefusal(
        table.update(
          {
            id: 1,
            items: [
              {
                id: 11,
                parent_id: 1,
                name: 'i11',
                details: [
                  {id: 111, item_id: 11, name: 'd111'},
                  {id: 211, item_id: 11, name: 'changed'}
                ]
              },
              {id: 12, parent_id: 1, name: 'i12'}
            ]
          },
          1
        ),
        'InvalidData'
      )
    })

    it('refuses a grandchild when the child has no stored grandchildren', function () {
      return expectRefusal(
        table.update(
          {
            id: 1,
            items: [
              {
                id: 11,
                parent_id: 1,
                name: 'i11',
                details: [{id: 111, item_id: 11, name: 'd111'}]
              },
              {
                id: 12,
                parent_id: 1,
                name: 'i12',
                details: [{id: 211, item_id: 12, name: 'changed'}]
              }
            ]
          },
          1
        ),
        'InvalidData'
      )
    })

    it('still changes, adds and removes the children of the parent itself', function () {
      return snapshot()
        .then(before =>
          table
            .update(
              {
                id: 1,
                name: 'p1x',
                profile: {id: 101, parent_id: 1, name: 'pf101x'},
                notes: [{id: 12, name: 'n12'}],
                items: [
                  {
                    id: 11,
                    parent_id: 1,
                    name: 'i11x',
                    details: [
                      {id: 111, item_id: 11, name: 'd111x'},
                      {id: 112, name: 'd112'}
                    ]
                  },
                  {id: 13, name: 'i13'}
                ]
              },
              1
            )
            .then(() => snapshot())
            .then(after => ({before, after}))
        )
        .then(({before, after}) => {
          const byId = (rows, id) => rows.find(r => r.id === id)
          assert.strictEqual(byId(after.ak_parent, 1).name, 'p1x')
          assert.strictEqual(
            byId(after.ak_profile, 101).name,
            'pf101x'
          )
          assert.deepStrictEqual(
            after.ak_item.map(r => [r.id, r.parent_id, r.name]),
            [
              [11, 1, 'i11x'],
              [13, 1, 'i13'],
              [21, 2, 'i21']
            ]
          )
          assert.deepStrictEqual(
            after.ak_detail.map(r => [r.id, r.item_id, r.name]),
            [
              [111, 11, 'd111x'],
              [112, 11, 'd112'],
              [211, 21, 'd211']
            ]
          )
          assert.deepStrictEqual(
            after.ak_note.map(r => [r.id, r.parent_id, r.name]),
            [
              [12, 1, 'n12'],
              [21, 2, 'n21']
            ]
          )
          // the rows of the other parents are untouched
          for (const name of tables) {
            const other = rows =>
              rows.filter(
                r =>
                  r.parent_id === 2 ||
                  r.item_id === 21 ||
                  (name === 'ak_parent' && r.id !== 1)
              )
            assert.deepStrictEqual(
              other(after[name]),
              other(before[name])
            )
          }
        })
    })

    it('scopes a child update to the stored parent', function () {
      return table.fetch({where: {id: 1}}).then(([parent]) =>
        // item 12 moves to parent 2 after the parent was read
        db
          .execute('UPDATE ak_item SET parent_id = 2 WHERE id = 12')
          .then(() => {
            parent.items[1].name = 'changed'
            return expectRefusal(parent.save())
          })
          .then(() => rowOf('ak_item', 12))
          .then(row => assert.strictEqual(row.name, 'i12'))
      )
    })

    it('scopes a child delete to the stored parent', function () {
      return table.fetch({where: {id: 1}}).then(([parent]) =>
        db
          .execute('UPDATE ak_item SET parent_id = 2 WHERE id = 12')
          .then(() => {
            parent.items = [parent.items[0]]
            return expectRefusal(parent.save())
          })
          .then(() => rowOf('ak_item', 12))
          .then(row => assert.strictEqual(row.parent_id, 2))
      )
    })

    it('scopes a grandchild update to the stored child', function () {
      return table.fetch({where: {id: 1}}).then(([parent]) =>
        db
          .execute('UPDATE ak_detail SET item_id = 21 WHERE id = 111')
          .then(() => {
            parent.items[0].details[0].name = 'changed'
            return expectRefusal(parent.save())
          })
          .then(() => rowOf('ak_detail', 111))
          .then(row => assert.strictEqual(row.name, 'd111'))
      )
    })

    // parent 3 has no children: with children, the foreign key check
    // refuses it, but only after the parent row was written
    it('refuses an update whose body key differs from the stored key', function () {
      return expectRefusal(
        table.update({id: 2, name: 'changed'}, 3),
        'InvalidData'
      )
    })

    it('refuses a body key differing from the stored key before writing children', function () {
      return expectRefusal(
        table.update(
          {id: 2, name: 'p3', notes: [{id: 99, name: 'new'}]},
          3
        ),
        'InvalidData'
      )
    })

    for (const value of ['abc', '99999999999', '1.5']) {
      it(`refuses the key '${value}' of an integer column`, function () {
        return expectRefusal(table.update({id: value, name: 'x'}, 3))
      })
    }

    it('refuses saving an instance whose key was changed', function () {
      return table.fetch({where: {id: 3}}).then(([parent]) => {
        parent.id = 2
        return expectRefusal(parent.save(), 'InvalidData')
      })
    })

    it('writes the stored row even when a hook changes the key', function () {
      const parent2 = all => all.ak_parent.find(r => r.id === 2)
      return snapshot().then(before =>
        table
          .update({name: 'changed'}, 3, {moveTo: 2})
          .catch(() => {})
          .then(() => snapshot())
          .then(after =>
            assert.deepStrictEqual(parent2(after), parent2(before))
          )
      )
    })

    it('coerces the integer keys of children assigned to an instance', function () {
      return table.fetch({where: {id: 3}}).then(([parent]) => {
        parent.notes = [{id: '31', name: 'n31'}]
        assert.strictEqual(parent.notes[0].id, 31)
        if (db.dialect === 'mssql') {
          // mssql refuses nothing new: the driver decides, as before
          parent.notes = [{id: 'x', name: 'nx'}]
          assert.strictEqual(parent.notes[0].id, 'x')
          return
        }
        assert.throws(
          () => {
            parent.notes = [{id: 'x', name: 'nx'}]
          },
          err =>
            err instanceof EntityError && err.errors[0].path === 'id'
        )
      })
    })

    it('saves the one child changed on an instance', function () {
      return snapshot().then(before =>
        table
          .fetch({where: {id: 1}})
          .then(([parent]) => {
            parent.items[1].name = 'i12x'
            return parent.save()
          })
          .then(() => snapshot())
          .then(after => {
            const changed = before.ak_item.map(r =>
              r.id === 12 ? Object.assign({}, r, {name: 'i12x'}) : r
            )
            assert.deepStrictEqual(after.ak_item, changed)
            for (const name of tables.filter(n => n !== 'ak_item')) {
              assert.deepStrictEqual(after[name], before[name])
            }
          })
      )
    })

    it('takes the parent key from the stored record when the body has none', function () {
      return table
        .update({name: 'p1x', notes: [{id: 12, name: 'n12'}]}, 1)
        .then(() => Promise.all([rowOf('ak_parent', 1), rowOf('ak_note', 12)]))
        .then(([parent, note]) => {
          assert.strictEqual(parent.name, 'p1x')
          assert.strictEqual(note.parent_id, 1)
        })
    })
  })

  describe('primary key compared the way the database compares it', function () {
    let db
    let table
    let skeys
    let nkeys
    // the validations that ran, while a spec records them
    let ran = null

    const names = (name, column) =>
      db
        .query(`SELECT ${column}, name FROM ${name} ORDER BY ${column}`)
        .then(res =>
          rowsOf(res).map(r => [String(r[column]).trim(), r.name])
        )

    before(function () {
      db = options.db
      const ddl = [
        'CREATE TABLE ak_code (code char(4) primary key, name varchar(30))',
        'CREATE TABLE ak_code_kid (id integer primary key, ' +
          'code char(4), name varchar(30))',
        'CREATE TABLE ak_skey (code varchar(10) primary key, name varchar(30))',
        'CREATE TABLE ak_skid (code varchar(10) primary key, ' +
          'parent_code varchar(10), name varchar(30))',
        'CREATE TABLE ak_nkey (code numeric(12, 0) primary key, ' +
          'name varchar(30))'
      ]
      return ddl
        .reduce(
          (chain, sql) => chain.then(() => db.execute(sql)),
          Promise.resolve()
        )
        .then(function () {
          const name = {type: 'string', maxLength: 30}
          const def = entity(
            'ak_code',
            {
              properties: {
                code: {type: 'string', maxLength: 4, primaryKey: true},
                name
              }
            },
            {dialect: db.dialect}
          )
          def.hasMany('ak_code_kid as kids', {
            properties: {
              id: {type: 'integer', primaryKey: true},
              code: {type: 'string', maxLength: 4, $ref: 'ak_code'},
              name
            }
          })
          table = def.new(db)
          const skey = entity(
            'ak_skey',
            {
              properties: {
                code: {type: 'string', maxLength: 10, primaryKey: true},
                name
              }
            },
            {dialect: db.dialect}
          )
          const record = label =>
            function () {
              if (ran) {
                ran.push(`${label}:${this.code}`)
              }
            }
          skey.validate('parent', record('parent'))
          const kids = skey.hasMany('ak_skid as kids', {
            properties: {
              code: {type: 'string', maxLength: 10, primaryKey: true},
              parent_code: {
                type: 'string',
                maxLength: 10,
                $ref: 'ak_skey'
              },
              name
            }
          })
          kids.validate('created', record('create'), {onUpdate: false})
          kids.validate('updated', record('update'), {onCreate: false})
          kids.validate('destroyed', record('destroy'), {
            onCreate: false,
            onUpdate: false,
            onDestroy: true
          })
          skeys = skey.new(db)
          nkeys = entity(
            'ak_nkey',
            {
              properties: {
                code: {type: 'number', primaryKey: true},
                name
              }
            },
            {dialect: db.dialect}
          ).new(db)
        })
    })

    beforeEach(function () {
      return [
        'DELETE FROM ak_code',
        'DELETE FROM ak_code_kid',
        'DELETE FROM ak_skey',
        'DELETE FROM ak_skid',
        'DELETE FROM ak_nkey',
        "INSERT INTO ak_nkey VALUES (1, 'one')",
        "INSERT INTO ak_code VALUES ('ab', 'first')",
        "INSERT INTO ak_code_kid VALUES (1, 'ab', 'k1')",
        "INSERT INTO ak_skey VALUES ('1', 'one')",
        "INSERT INTO ak_skey VALUES ('0', 'zero')",
        "INSERT INTO ak_skid VALUES ('1', '1', 'kid one')"
      ].reduce(
        (chain, sql) => chain.then(() => db.execute(sql)),
        Promise.resolve()
      )
    })

    after(function () {
      return [
        'ak_code',
        'ak_code_kid',
        'ak_skey',
        'ak_skid',
        'ak_nkey'
      ].reduce(
        (chain, name) =>
          chain.then(() => db.execute(`DROP TABLE ${name}`)),
        Promise.resolve()
      )
    })

    const refused = promise =>
      promise.then(
        () => {
          throw new Error('the update should have been refused')
        },
        err => assert(err instanceof EntityError, err.message)
      )

    for (const value of ['abc', '', '1x']) {
      it(`refuses the key '${value}' of a numeric column, in a usable transaction`, function () {
        return db
          .transaction(transaction =>
            refused(
              nkeys.update({code: value, name: 'changed'}, 1, {
                transaction
              })
            ).then(() =>
              db.query('SELECT name FROM ak_nkey', [], {transaction})
            )
          )
          .then(res =>
            assert.deepStrictEqual(
              rowsOf(res).map(r => r.name),
              ['one']
            )
          )
      })
    }

    it('runs the validations of new and removed records by stored key', function () {
      const seen = []
      ran = seen
      return skeys
        .update(
          {
            code: '1',
            kids: [{code: '01', name: 'new kid'}]
          },
          '1'
        )
        .finally(() => {
          ran = null
        })
        .then(() =>
          assert.deepStrictEqual(seen, [
            'parent:1',
            'create:01',
            'destroy:1'
          ])
        )
    })

    it('checks the key before running the validations', function () {
      const seen = []
      ran = seen
      return refused(skeys.update({code: '01', name: 'x'}, '1'))
        .finally(() => {
          ran = null
        })
        .then(() => assert.deepStrictEqual(seen, []))
    })

    it('refuses a child foreign key that only reads as the parent key', function () {
      return db
        .execute("INSERT INTO ak_skey VALUES ('01', 'zero one')")
        .then(() =>
          db.execute("INSERT INTO ak_skid VALUES ('k1', '01', 'kid')")
        )
        .then(() =>
          refused(
            skeys.update(
              {
                code: '01',
                kids: [{code: 'k1', parent_code: 1, name: 'changed'}]
              },
              '01'
            )
          )
        )
        .then(() =>
          db.query("SELECT name FROM ak_skid WHERE code = 'k1'")
        )
        .then(res => assert.strictEqual(rowsOf(res)[0].name, 'kid'))
    })

    it('accepts a body key that names the stored row without its padding', function () {
      return table
        .update({code: 'ab', name: 'second'}, 'ab')
        .then(() => names('ak_code', 'code'))
        .then(rows => assert.deepStrictEqual(rows, [['ab', 'second']]))
    })

    it('accepts the children of a parent whose body key is unpadded', function () {
      return table
        .update(
          {
            code: 'ab',
            name: 'second',
            kids: [{id: 1, code: 'ab', name: 'k1x'}]
          },
          'ab'
        )
        .then(() => names('ak_code_kid', 'id'))
        .then(rows => assert.deepStrictEqual(rows, [['1', 'k1x']]))
    })

    it('checks a differing body key without reading the associations', function () {
      // every statement sent through query(), execute() included
      const statements = []
      const query = db.query
      db.query = function (statement, params, options) {
        statements.push(statement)
        return query.call(this, statement, params, options)
      }
      return table
        .update({code: 'ab', name: 'second'}, 'ab')
        .finally(() => {
          db.query = query
        })
        .then(() => {
          const reads = statements.filter(
            s => /^\s*SELECT/i.test(s) && /ak_code_kid/.test(s)
          )
          assert.strictEqual(reads.length, 1, reads.join('\n'))
        })
    })

    for (const [body, stored] of [
      ['01', '1'],
      [' 1', '1'],
      ['1.0', '1'],
      ['0x1', '1'],
      ['', '0']
    ]) {
      it(`refuses the string key '${body}' for the stored '${stored}'`, function () {
        return skeys.update({code: body, name: 'changed'}, stored).then(
          () => {
            throw new Error('the update should have been refused')
          },
          err => {
            assert(err instanceof EntityError, err.message)
            return names('ak_skey', 'code').then(rows =>
              assert.deepStrictEqual(rows, [
                ['0', 'zero'],
                ['1', 'one']
              ])
            )
          }
        )
      })
    }

    it('refuses a second child whose string key reads as a stored one', function () {
      return skeys
        .update(
          {
            code: '1',
            kids: [
              {code: '1', parent_code: '1', name: 'kid one'},
              {code: '01', parent_code: '1', name: 'changed'}
            ]
          },
          '1'
        )
        .then(
          () => {
            throw new Error('the update should have been refused')
          },
          err => {
            assert(err instanceof EntityError, err.message)
            return names('ak_skid', 'code').then(rows =>
              assert.deepStrictEqual(rows, [['1', 'kid one']])
            )
          }
        )
    })

    it('refuses a child string key that only reads as the same number', function () {
      return skeys
        .update(
          {
            code: '1',
            kids: [{code: '01', parent_code: '1', name: 'changed'}]
          },
          '1'
        )
        .then(
          () => {
            throw new Error('the update should have been refused')
          },
          err => {
            assert(err instanceof EntityError, err.message)
            return names('ak_skid', 'code').then(rows =>
              assert.deepStrictEqual(rows, [['1', 'kid one']])
            )
          }
        )
    })
  })
}
