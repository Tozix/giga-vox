import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { Pool } from 'pg';

async function main() {
  const databaseUrl =
    process.env.DATABASE_URL ||
    'postgresql://user:password@localhost:5432/gigavox?schema=public';

  const pool = new Pool({
    connectionString: databaseUrl,
    max: 10,
    connectionTimeoutMillis: 10000,
  });

  const adapter = new PrismaPg(pool, {
    schema: 'public',
  });

  const prisma = new PrismaClient({ adapter });

  const adminToken = 'secret_node_token';

  const token = await prisma.token.upsert({
    where: { token: adminToken },
    update: {},
    create: {
      token: adminToken,
      name: 'Admin Token',
    },
  });

  console.log({ token });

  await prisma.$disconnect();
  await pool.end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
