const DEFAULT_PORT = 5432

async function rdsSigner(target) {
  const { Signer } = await import('@aws-sdk/rds-signer')
  return new Signer(target)
}

async function rdsCertificates() {
  const profiles = await import('aws-ssl-profiles')
  return profiles.default.ca
}

export function iamTarget(url) {
  const address = new URL(url)
  if (address.password) throw new Error('DATABASE_URL must not hold a password when DATABASE_IAM_AUTH is on')
  const user = decodeURIComponent(address.username)
  const database = decodeURIComponent(address.pathname.replace(/^\//, ''))
  if (!address.hostname || !user || !database)
    throw new Error('DATABASE_URL must name the host, the user and the database when DATABASE_IAM_AUTH is on')
  return { host: address.hostname, port: Number(address.port || DEFAULT_PORT), user, database }
}

export async function connectionSettings(
  input,
  tools = { signer: rdsSigner, certificates: rdsCertificates },
) {
  const common = {
    application_name: 'propolis',
    keepAlive: true,
    connectionTimeoutMillis: 10_000,
    statement_timeout: input.statementTimeoutMs,
    query_timeout: input.statementTimeoutMs + 5_000,
    ...(input.searchPath ? { options: `-c search_path=${input.searchPath}` } : {}),
  }
  if (!input.iamRegion) return { ...common, connectionString: input.url }
  const target = iamTarget(input.url)
  const signer = await tools.signer({
    hostname: target.host,
    port: target.port,
    username: target.user,
    region: input.iamRegion,
  })
  return {
    ...common,
    ...target,
    password: () => signer.getAuthToken(),
    ssl: { ca: await tools.certificates(), rejectUnauthorized: true },
  }
}
