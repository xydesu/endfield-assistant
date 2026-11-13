const { Sequelize } = require('sequelize');
const fs = require('fs');
const path = require('path');

const requestedDialect = (process.env.DB_DIALECT || 'sqlite').toLowerCase();
const isMongo = requestedDialect === 'mongodb' || requestedDialect === 'mongo';
const sequelizeDialects = new Set(['sqlite', 'mysql', 'mariadb', 'postgres', 'mssql']);

let dialect = requestedDialect;
let sequelize = null;
let mongoose = null;
let mongoConnectionPromise = null;
let sqliteStoragePath = null;

const isDev = process.env.NODE_ENV === 'development';
const dbLogging = isDev ? console.log : false;

if (isMongo) {
    dialect = 'mongodb';
    const mongoUri = process.env.MONGODB_URI || process.env.DB_URI || 'mongodb://127.0.0.1:27017/endfield_assistant';

    try {
        mongoose = require('mongoose');
    } catch (error) {
        throw new Error('MongoDB mode requires "mongoose". Run "npm install" to install dependencies.');
    }

    mongoose.set('strictQuery', true);
    mongoConnectionPromise = mongoose.connect(mongoUri);
} else {
    if (!sequelizeDialects.has(dialect)) {
        console.warn(`[Database] Unsupported DB_DIALECT "${requestedDialect}". Falling back to sqlite.`);
        dialect = 'sqlite';
    }

    if (dialect === 'sqlite') {
        sqliteStoragePath = process.env.SQLITE_STORAGE || path.join(__dirname, 'database.sqlite');
        sequelize = new Sequelize({
            dialect,
            logging: dbLogging,
            storage: sqliteStoragePath,
        });
    } else if (process.env.DB_URI) {
        sequelize = new Sequelize(process.env.DB_URI, {
            dialect,
            logging: dbLogging,
        });
    } else {
        sequelize = new Sequelize({
            dialect,
            logging: dbLogging,
            host: process.env.DB_HOST || '127.0.0.1',
            port: process.env.DB_PORT ? parseInt(process.env.DB_PORT, 10) : undefined,
            database: process.env.DB_NAME || 'endfield_assistant',
            username: process.env.DB_USER || 'root',
            password: process.env.DB_PASSWORD || '',
        });
    }
}

/**
 * 檢查 SQLite 資料庫檔案與所在目錄是否具備寫入權限（供啟動診斷使用）
 * @param {string|null} [targetPath]
 */
function assertSqliteWritable(targetPath = sqliteStoragePath) {
    if (dialect !== 'sqlite' && targetPath === sqliteStoragePath) return;
    if (!targetPath || targetPath === ':memory:') return;

    const resolvedFile = path.resolve(targetPath);
    const parentDir = path.dirname(resolvedFile);
    const uidInfo = typeof process.getuid === 'function' ? ` (uid=${process.getuid()}, gid=${process.getgid()})` : '';

    try {
        fs.accessSync(parentDir, fs.constants.W_OK);
        if (fs.existsSync(resolvedFile)) {
            fs.accessSync(resolvedFile, fs.constants.R_OK | fs.constants.W_OK);
        }
    } catch (err) {
        throw new Error(
            `SQLite storage is not writable at "${resolvedFile}"${uidInfo}: ${err.code || err.message}. ` +
            'If running via Docker bind mount, ensure host directory and database file are owned by the container user (e.g. chown -R 1000:1000 ./database ./assets).'
        );
    }
}

module.exports = {
    dialect,
    isMongo,
    sequelize,
    mongoose,
    mongoConnectionPromise,
    sqliteStoragePath,
    assertSqliteWritable,
};
