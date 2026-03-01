import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcrypt';

async function seedAdmin() {
  const prisma = new PrismaClient();

  try {
    console.log('🔍 Checking for existing admin user...');

    // Проверяем, существует ли уже админ
    const existingAdmin = await prisma.apiToken.findFirst({
      where: {
        name: 'admin',
        is_active: true,
      },
    });

    if (existingAdmin) {
      console.log('⚠️ Admin token already exists, skipping seed');
      return;
    }

    console.log('🔐 Creating admin user and token...');

    // Создаем хеш пароля для админа
    const adminPassword = process.env.ADMIN_PASSWORD || 'admin';
    const passwordHash = await bcrypt.hash(adminPassword, 10);

    // Создаем пользователя (если нужен)
    const adminUser = await prisma.user.upsert({
      where: { username: process.env.ADMIN_USERNAME || 'admin' },
      update: {
        password_hash: passwordHash,
        role: 'ADMIN',
      },
      create: {
        username: process.env.ADMIN_USERNAME || 'admin',
        password_hash: passwordHash,
        email: process.env.ADMIN_EMAIL || 'admin@giga-vox.local',
        role: 'ADMIN',
      },
    });

    // Создаем админский токен
    const adminToken = await prisma.apiToken.create({
      data: {
        name: 'admin',
        token: process.env.ADMIN_TOKEN || 'admin_' + Date.now().toString(36),
        is_active: true,
        user_id: adminUser.id,
        created_by: adminUser.id,
      },
    });

    console.log('✅ Admin user and token created successfully!');
    console.log('👤 Username:', adminUser.username);
    console.log('🔑 Admin Token:', adminToken.token);
    console.log('📧 Email:', adminUser.email);

    // Также создаем тестовый токен для разработки
    const testToken = await prisma.apiToken.create({
      data: {
        name: 'development',
        token: 'dev_' + Date.now().toString(36),
        is_active: true,
        user_id: adminUser.id,
        created_by: adminUser.id,
      },
    });

    console.log('🧪 Development token created:', testToken.token);

  } catch (error) {
    console.error('❌ Error seeding admin:', error);
    throw error;
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  seedAdmin().catch(console.error);
}

export { seedAdmin };