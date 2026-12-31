// Stands in for `@testcontainers/postgresql` while tests run. The real one needs
// control of Docker, which would let a coding agent's code out of its container.
// The factory has already started this database beside the tests. Anything not
// offered here is missing on purpose, so a test that needs it fails.
const connection = {
  host: "127.0.0.1",
  port: 5432,
  database: "test",
  username: "test",
  password: "test",
};

class StartedPostgreSqlContainer {
  getHost() {
    return connection.host;
  }
  getPort() {
    return connection.port;
  }
  getDatabase() {
    return connection.database;
  }
  getUsername() {
    return connection.username;
  }
  getPassword() {
    return connection.password;
  }
  getConnectionUri() {
    const { host, port, database, username, password } = connection;
    return `postgres://${username}:${password}@${host}:${port}/${database}`;
  }
  async stop() {}
}

class PostgreSqlContainer {
  async start() {
    return new StartedPostgreSqlContainer();
  }
}

exports.PostgreSqlContainer = PostgreSqlContainer;
exports.StartedPostgreSqlContainer = StartedPostgreSqlContainer;
