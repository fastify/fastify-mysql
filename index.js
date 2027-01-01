'use strict'

const fp = require('fastify-plugin')
const { format, escape, escapeId } = require('mysql2')

function fastifyMysql (fastify, options, next) {
  const { type, name, promise: usePromise, connectionString, ...connectionOptions } = options
  const mysql = usePromise ? require('mysql2/promise') : require('mysql2')
  const config = connectionString || connectionOptions
  const isConnection = type === 'connection'
  let cancelled = false
  let cleanupPromise
  let clientPromise

  // Install lifecycle handlers before acquiring a client. Promise connections can
  // arrive after boot has failed; shutdown must also await and close those clients.
  fastify.addHook('onClose', () => closeClientOnce())
  function closeClientOnce () {
    cancelled = true
    if (!cleanupPromise) {
      cleanupPromise = clientPromise.then(
        client => {
          // A callback connection exists before its handshake completes. If it
          // fails, mysql2 may never invoke end()'s callback; discard it directly.
          if (isConnection && !usePromise && !client.authorized) return client.destroy()
          return endClient(client, usePromise)
        },
        // Acquisition failed, so there is no client to close.
        () => {}
      )
    }
    return cleanupPromise
  }

  // Client acquisition does not observe Fastify startup timeouts. This child
  // step lets after() initiate cleanup on timeout, even without an explicit close.
  // Calling ready() here instead would stall awaited registration.
  fastify.register(fp(function initializeMySQL (_fastify, _options, done) {
    clientPromise = Promise.resolve().then(() => isConnection
      ? mysql.createConnection(config)
      : mysql.createPool(config))

    clientPromise.then(async client => {
      await checkConnection(client, usePromise)
      if (cancelled) return

      decorateClient(fastify, client, name, isConnection)
      done()
    }).catch(err => {
      const shouldNotifyStartup = !cancelled
      // Preserve the startup error; close() still observes any cleanup failure.
      closeClientOnce().catch(() => {})
      if (shouldNotifyStartup) done(err)
    })
  }))
  fastify.after((err, done) => {
    // Report the boot error immediately; shutdown awaits the cached cleanup.
    if (err) closeClientOnce().catch(() => {})
    done(err)
  })
  next()
}

function checkConnection (client, usePromise) {
  if (usePromise) return client.query('SELECT NOW()')

  return new Promise((resolve, reject) => {
    client.query('SELECT NOW()', err => {
      if (err) reject(err)
      else resolve()
    })
  })
}

function endClient (client, usePromise) {
  if (usePromise) return client.end()

  return new Promise((resolve, reject) => {
    client.end(err => {
      if (err) reject(err)
      else resolve()
    })
  })
}

function decorateClient (fastify, client, name, isConnection) {
  const db = {
    format,
    escape,
    escapeId,
    [isConnection ? 'connection' : 'pool']: client,
    query: client.query.bind(client),
    execute: client.execute.bind(client)
  }
  if (!isConnection) db.getConnection = client.getConnection.bind(client)

  if (name) {
    if (!Object.hasOwn(fastify, 'mysql')) {
      fastify.decorate('mysql', Object.assign(Object.create(null), fastify.mysql))
    }

    if (Object.hasOwn(fastify.mysql, name)) {
      throw new Error(`fastify-mysql '${name}' instance name has already been registered`)
    }

    Object.defineProperty(fastify.mysql, name, { value: db, enumerable: true, configurable: true, writable: true })
  } else {
    if (fastify.mysql) {
      throw new Error('fastify-mysql has already been registered')
    }
    fastify.decorate('mysql', db)
  }
}

function isMySQLPoolOrPromisePool (obj) {
  return obj && typeof obj.query === 'function' && typeof obj.execute === 'function' && typeof obj.getConnection === 'function' && typeof obj.pool === 'object'
}

function isMySQLConnectionOrPromiseConnection (obj) {
  return obj && typeof obj.query === 'function' && typeof obj.execute === 'function' && typeof obj.connection === 'object'
}

function isMySQLPool (obj) {
  return isMySQLPoolOrPromisePool(obj) && typeof obj.pool.promise === 'function'
}

function isMySQLPromisePool (obj) {
  return isMySQLPoolOrPromisePool(obj) && obj.pool.promise === undefined
}

function isMySQLConnection (obj) {
  return isMySQLConnectionOrPromiseConnection(obj) && typeof obj.connection.promise === 'function' && typeof obj.connection.authorized === 'boolean'
}

function isMySQLPromiseConnection (obj) {
  return isMySQLConnectionOrPromiseConnection(obj) && obj.connection.promise === undefined
}

module.exports = fp(fastifyMysql, {
  fastify: '6.x',
  name: '@fastify/mysql'
})
module.exports.default = fastifyMysql
module.exports.fastifyMysql = fastifyMysql
module.exports.isMySQLPool = isMySQLPool
module.exports.isMySQLPromisePool = isMySQLPromisePool
module.exports.isMySQLConnection = isMySQLConnection
module.exports.isMySQLPromiseConnection = isMySQLPromiseConnection
