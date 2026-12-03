// Inlined from github.com/andrglo/sql-view (was an external dep until 2026-05-25).
// Adapted from https://github.com/cnect/sails-sqlserver/blob/master/lib/sql.js

const _ = require('lodash')
const assert = require('assert')

// Identifiers coming from a fetch criteria are escaped by doubling the
// closing quote character - the standard SQL escape - so any character is
// safe inside them. The cast type cannot be escaped the same way (quoting
// it would break the cast), so it is validated and rejected instead
const CAST_TYPE = /^[a-z][a-z0-9_]*$/

const sql = {
  wrap: function(identifier) {
    let options = identifier.split(':')
    identifier = options[0]
    if (sql.dialect === 'postgres') {
      identifier = '"' + identifier.replace(/"/g, '""') + '"'
      if (options.length > 1) {
        options = options.slice(1)
        if (options[0].startsWith('as')) {
          const type = options[0].substr(2).toLocaleLowerCase()
          if (!CAST_TYPE.test(type)) {
            throw new Error('Invalid cast type: ' + type)
          }
          identifier = `${identifier}::${type}`
        }
        if (options.includes('ai')) {
          identifier = `public.f_unaccent(${identifier})`
        }
        if (options.includes('ci')) {
          identifier = `lower(${identifier})`
        }
      }
      return identifier
    } else {
      return '[' + identifier.replace(/]/g, ']]') + ']'
    }
  },

  values: function(values, key) {
    return sql.buildWhere(values, sql.prepareValue, ', ', key)
  },

  prepareCriterion: function(value, key, parentKey) {
    // The association search is resolved by the caller: the parent key
    // names a hasMany association, never an identifier, and the value is
    // always bound as a parameter. Handled before the object recursion so
    // an object or array payload cannot slip through as a where clause
    if (parentKey && key === 'search') {
      const fn = sql.context && sql.context.buildAssociationSearch
      if (!fn) {
        throw new Error('Unknown comparator: ' + key)
      }
      if (typeof value !== 'string' && typeof value !== 'number') {
        throw new Error('Invalid search value for: ' + parentKey)
      }
      // an empty text is not a match all: LIKE '%%' still demands a
      // child row with a non null searchable column, so a cleared
      // search box would silently drop the childless parents
      if (String(value).trim() === '') {
        throw new Error('Invalid search value for: ' + parentKey)
      }
      return fn(parentKey, String(value), sql.prepareValue, sql.outerAlias)
    }
    if (_.isObject(value) && !_.isDate(value) && !Array.isArray(value)) {
      return sql.where(value, null, key)
    }
    let attrStr
    if (parentKey) {
      attrStr = sql.wrap(parentKey)
      if (key === 'lt') {
        return attrStr + '<' + sql.prepareValue(value)
      } else if (key === 'lte') {
        return attrStr + '<=' + sql.prepareValue(value)
      } else if (key === 'gt') {
        return attrStr + '>' + sql.prepareValue(value)
      } else if (key === 'gte') {
        return attrStr + '>=' + sql.prepareValue(value)
      } else if (key === 'not') {
        if (value === null) {
          return attrStr + ' IS NOT NULL'
        } else if (Array.isArray(value)) {
          return attrStr + ' NOT IN (' + sql.values(value, key) + ')'
        } else {
          return attrStr + '<>' + sql.prepareValue(value)
        }
      } else if (
        key === 'like' ||
        key === 'contains' ||
        key === 'startsWith' ||
        key === 'endsWith'
      ) {
        if (key === 'contains') {
          value = '%' + value + '%'
        } else if (key === 'startsWith') {
          value += '%'
        } else if (key === 'endsWith') {
          value = '%' + value
        }
        return attrStr + ' LIKE ' + sql.prepareValue(value)
      } else {
        throw new Error('Unknown comparator: ' + key)
      }
    } else {
      attrStr = sql.wrap(key)
      if (value === null) {
        return attrStr + ' IS NULL'
      } else {
        return attrStr + '=' + sql.prepareValue(value, key)
      }
    }
  },

  prepareValue: function(value) {
    sql.params.push(value)
    return '$' + sql.params.length
  },

  where: function(where, key, parentKey) {
    return sql.buildWhere(where, sql.predicate, ' AND ', undefined, parentKey)
  },

  predicate: function(criterion, key, parentKey) {
    let partial = ''
    if (parentKey) {
      return sql.prepareCriterion(criterion, key, parentKey)
    }
    if (key.toLowerCase() === 'or') {
      partial = sql.buildWhere(criterion, sql.where, ' OR ')
      return ' ( ' + partial + ' ) '
    } else if (key.toLowerCase() === 'and') {
      partial = sql.buildWhere(criterion, sql.where, ' AND ')
      return ' ( ' + partial + ' ) '
    } else if (Array.isArray(criterion)) {
      const values = sql.values(criterion, key) || 'NULL'
      partial = sql.wrap(key) + ' IN (' + values + ')'
      return partial
    } else {
      return sql.prepareCriterion(criterion, key)
    }
  },

  buildWhere: function(collection, fn, separator, keyOverride, parentKey) {
    separator = separator || ', '
    let where = ''
    _.forEach(collection, function(value, key) {
      where += fn(value, keyOverride || key, parentKey)
      where += separator
    })
    return _.trim(where, separator)
  }
}

module.exports = function(dialect) {
  return {
    build: function(view, criteria, context) {
      criteria = criteria || {}
      sql.dialect = dialect || 'mssql'
      sql.params = []
      sql.context = context || {}
      // the outer where is applied to the derived table, so the only
      // names visible to a correlated subquery are its aliases
      sql.outerAlias = isView(view) ? 't' : sql.wrap(view)
      const statement = build(view, criteria)
      sql.context = {}
      return {
        statement: statement,
        params: sql.params
      }
    }
  }
}

function build(view, criteria) {
  const columns = []
  const groupBy = []
  const orderBy = []
  const where = criteria.where ? sql.where(criteria.where) : void 0

  _.forEach(toArray(criteria.select), function(column) {
    const info = splitAlias(column)
    columns.push(info.column + ' AS ' + info.as)
  })

  _.forEach(toArray(criteria.groupBy), function(column) {
    const info = splitAlias(column)
    columns.push(info.column + ' AS ' + info.as)
    groupBy.push(info.column)
  })

  _.forEach(toArray(criteria.sum), function(column) {
    const info = splitAlias(column)
    columns.push('SUM(' + info.column + ') AS ' + info.as)
  })

  _.forEach(toArray(criteria.avg), function(column) {
    const info = splitAlias(column)
    columns.push('AVG(' + info.column + ') AS ' + info.as)
  })

  _.forEach(toArray(criteria.max), function(column) {
    const info = splitAlias(column)
    columns.push('MAX(' + info.column + ') AS ' + info.as)
  })

  _.forEach(toArray(criteria.min), function(column) {
    const info = splitAlias(column)
    columns.push('MIN(' + info.column + ') AS ' + info.as)
  })

  _.forEach(toArray(criteria.count), function(column) {
    const info = splitAlias(column)
    columns.push('COUNT(' + info.column + ') AS ' + info.as)
  })

  _.forEach(toArray(criteria.order), function(column) {
    let direction
    if (column.substr(column.length - 4).toUpperCase() === ' ASC') {
      direction = 'ASC'
      column = column.substr(0, column.length - 4)
    } else if (column.substr(column.length - 5).toUpperCase() === ' DESC') {
      direction = 'DESC'
      column = column.substr(0, column.length - 5)
    }
    orderBy.push(sql.wrap(column) + (direction ? ' ' + direction : ''))
  })

  let statement =
    'SELECT ' +
    (columns.length ? columns.join() : '*') +
    ' FROM ' +
    (isView(view) ? '(' + view + ') t' : sql.wrap(view)) +
    (where ? ' WHERE ' + where : '') +
    (groupBy.length ? ' GROUP BY ' + groupBy.join() : '')

  if (sql.dialect === 'postgres') {
    if (orderBy.length) {
      statement += ' ORDER BY ' + orderBy.join()
    }
    if (criteria.limit) {
      statement += ' LIMIT ' + checkPaging(criteria.limit, 'limit')
    }
    if (criteria.skip) {
      assert(criteria.order, 'Order should be defined when using skip')
      statement += ' OFFSET ' + checkPaging(criteria.skip, 'skip')
    }
  } else {
    // msssql
    if (criteria.skip) {
      assert(criteria.order, 'Order should be defined when using skip')
      statement =
        'SELECT' +
        (criteria.limit
          ? ' TOP ' + checkPaging(criteria.limit, 'limit')
          : '') +
        ' * FROM (SELECT ROW_NUMBER() OVER (ORDER BY ' +
        orderBy.join() +
        ') AS row_number,* FROM (' +
        statement +
        ') t) t ' +
        'WHERE row_number > ' +
        checkPaging(criteria.skip, 'skip') +
        // TOP without ORDER BY is not deterministic: SQL Server may
        // return any n rows past skip, in any order (a parallel plan
        // can skip or repeat rows across pages)
        ' ORDER BY row_number'
    } else {
      if (orderBy.length) {
        statement += ' ORDER BY ' + orderBy.join()
      }
      if (criteria.limit) {
        statement = statement.replace(
            'SELECT ',
            'SELECT TOP ' + checkPaging(criteria.limit, 'limit') + ' '
        )
      }
    }
  }
  return statement
}

function splitAlias(name) {
  const res = {}
  const re = /^(.+) as (.+)$/i
  const match = re.exec(name)
  if (match) {
    res.column = sql.wrap(match[1])
    res.as = sql.wrap(match[2])
  } else {
    res.column = sql.wrap(name)
    res.as = res.column
  }
  return res
}

// The paging values are interpolated in the statement, not parameterized,
// so they must be proven to be plain non negative integers. A numeric
// string is accepted - that is what a query parameter delivers - but what
// is interpolated is always the coerced number, never the given value
function checkPaging(value, name) {
  const number = Number(value)
  if (!Number.isInteger(number) || number < 0) {
    throw new Error('Invalid ' + name + ': ' + value)
  }
  return number
}

function toArray(element) {
  return element ? (Array.isArray(element) ? element : [element]) : void 0
}

function isView(view) {
  return view.toLowerCase().indexOf('select') !== -1
}
