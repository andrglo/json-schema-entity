const PgCrLayer = require('pg-cr-layer')
const MssqlCrLayer = require('mssql-cr-layer')
const jst = require('../src/json-schema-table')

const spec = require('./spec')
const sqlViewSpec = require('./sql-view-spec')
require('./sql-view-unit-spec')
const adapterWrapSpec = require('./adapter-wrap-spec')
require('./adapter-wrap-unit-spec')
const associationSearchSpec = require('./association-search-spec')
require('./association-search-unit-spec')
const schemaOptionSpec = require('./schema-option-spec')
const dateInDatetimeSpec = require('./date-in-datetime-spec')
const enumNullSpec = require('./enum-null-spec')
const associationKeysSpec = require('./association-keys-spec')
const integerCoercionSpec = require('./integer-coercion-spec')
const jstSpec = require('./json-schema-table-spec')
const personSchema = require('./schemas/person.json')

const pgConfig = {
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD,
  database: 'postgres',
  host: process.env.POSTGRES_HOST || 'localhost',
  port: process.env.POSTGRES_PORT || 5432,
  pool: {
    max: 10,
    idleTimeout: 30000
  }
}
const pg = new PgCrLayer(pgConfig)

const mssqlConfig = {
  user: process.env.MSSQL_USER || 'sa',
  password: process.env.MSSQL_PASSWORD,
  database: 'master',
  host: process.env.MSSQL_HOST || 'localhost',
  port: process.env.MSSQL_PORT || 1433,
  pool: {
    max: 10,
    idleTimeout: 30000
  }
}
const mssql = new MssqlCrLayer(mssqlConfig)

const databaseName = 'test-json-schema-entity'
const pgDatabaseName = process.env.POSTGRES_DATABASE || databaseName
const mssqlDatabaseName = process.env.MSSQL_DATABASE || databaseName

function createPostgresDb(dbName) {
  return pg
    .execute('DROP DATABASE IF EXISTS "' + dbName + '";')
    .then(function () {
      return pg.execute('CREATE DATABASE "' + dbName + '"')
    })
}

function createMssqlDb(dbName) {
  return mssql.execute(
    "IF EXISTS(select * from sys.databases where name='" +
      dbName +
      "') DROP DATABASE [" +
      dbName +
      '];' +
      'CREATE DATABASE [' +
      dbName +
      '];'
  )
}

const pgOptions = {}
const mssqlOptions = {}

before(function (done) {
  pg.connect()
    .then(function () {
      return createPostgresDb(pgDatabaseName)
        .then(function () {
          return createPostgresDb(pgDatabaseName + '2')
        })
        .then(function () {
          return createPostgresDb(pgDatabaseName + '3')
        })
        .then(function () {
          console.log('Postgres dbs created')
          return pg.close()
        })
        .then(function () {
          console.log('Postgres db creation connection closed')
          pgConfig.database = pgDatabaseName
          console.log('Postgres will connect to', pgConfig.database)
          pgOptions.db = new PgCrLayer(pgConfig)
          pgConfig.database = pgDatabaseName + '2'
          pgOptions.db2 = new PgCrLayer(pgConfig)
          pgConfig.database = pgDatabaseName + '3'
          pgOptions.db3 = new PgCrLayer(pgConfig)
          return pgOptions.db.connect()
        })
        .then(function () {
          return pgOptions.db3.connect()
        })
        .then(function () {
          return jst('person', personSchema, {db: pgOptions.db}).create()
        })
    })
    .then(function () {
      return mssql.connect().then(function () {
        return createMssqlDb(mssqlDatabaseName)
          .then(function () {
            return createMssqlDb(mssqlDatabaseName + '2')
          })
          .then(function () {
            return createMssqlDb(mssqlDatabaseName + '3')
          })
          .then(function () {
            console.log('Mssql dbs created')
            return mssql.close()
          })
          .then(function () {
            console.log('Mssql db creation connection closed')
            mssqlConfig.database = mssqlDatabaseName
            console.log('Mssql will connect to', mssqlConfig.database)
            mssqlOptions.db = new MssqlCrLayer(mssqlConfig)
            mssqlConfig.database = mssqlDatabaseName + '2'
            mssqlOptions.db2 = new MssqlCrLayer(mssqlConfig)
            mssqlConfig.database = mssqlDatabaseName + '3'
            mssqlOptions.db3 = new MssqlCrLayer(mssqlConfig)
            return mssqlOptions.db.connect()
          })
          .then(function () {
            return mssqlOptions.db3.connect()
          })
          .then(function () {
            return jst('person', personSchema, {db: mssqlOptions.db}).create()
          })
      })
    })
    .then(function () {
      done()
    })
    .catch(function (error) {
      done(error)
    })
})

describe('postgres', function () {
  let duration
  before(function () {
    duration = process.hrtime()
  })
  spec(pgOptions)
  after(function () {
    duration = process.hrtime(duration)
    console.info(
      'postgres finished after: %ds %dms',
      duration[0],
      duration[1] / 1000000
    )
  })
})

describe('mssql', function () {
  let duration
  before(function () {
    duration = process.hrtime()
  })
  spec(mssqlOptions)
  after(function () {
    duration = process.hrtime(duration)
    console.info(
      'mssql finished after: %ds %dms',
      duration[0],
      duration[1] / 1000000
    )
  })
})

describe('date in datetime column (postgres)', function () {
  dateInDatetimeSpec(pgOptions)
})

describe('date in datetime column (mssql)', function () {
  dateInDatetimeSpec(mssqlOptions)
})

describe('enum null (postgres)', function () {
  enumNullSpec(pgOptions)
})

describe('enum null (mssql)', function () {
  enumNullSpec(mssqlOptions)
})

describe('association keys (postgres)', function () {
  associationKeysSpec(pgOptions)
})

describe('association keys (mssql)', function () {
  associationKeysSpec(mssqlOptions)
})

describe('integer coercion (postgres)', function () {
  integerCoercionSpec(pgOptions)
})

describe('integer coercion (mssql)', function () {
  integerCoercionSpec(mssqlOptions)
})

describe('sql-view (postgres)', function () {
  sqlViewSpec(pgOptions)
})

describe('sql-view (mssql)', function () {
  sqlViewSpec(mssqlOptions)
})

describe('adapter wrap (postgres)', function () {
  adapterWrapSpec(pgOptions)
})

describe('adapter wrap (mssql)', function () {
  adapterWrapSpec(mssqlOptions)
})

describe('association search round trip (postgres)', function () {
  associationSearchSpec(pgOptions, 'postgres')
})

describe('association search round trip (mssql)', function () {
  associationSearchSpec(mssqlOptions, 'mssql')
})

describe('schema option (postgres)', function () {
  schemaOptionSpec(pgOptions)
})

describe('schema option (mssql)', function () {
  schemaOptionSpec(mssqlOptions)
})

describe('json-schema-table (postgres)', function () {
  jstSpec({
    get db() {
      return pgOptions.db3
    }
  })
})

describe('json-schema-table (mssql)', function () {
  jstSpec({
    get db() {
      return mssqlOptions.db3
    }
  })
})

after(function () {
  if (mssqlOptions.db) {
    mssqlOptions.db.close()
    mssqlOptions.db2.close()
    if (mssqlOptions.db3) mssqlOptions.db3.close()
  }
  if (pgOptions.db) {
    pgOptions.db.close()
    pgOptions.db2.close()
    if (pgOptions.db3) pgOptions.db3.close()
  }
})
