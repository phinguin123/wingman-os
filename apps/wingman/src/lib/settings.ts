import { prisma } from "./db";

export async function getSettings() {
  const existing = await prisma.appSettings.findUnique({ where: { id: 1 } });
  if (existing) return existing;
  return prisma.appSettings.upsert({
    where: { id: 1 },
    update: {},
    create: {
      id: 1,
      monthlyCapUsd: Number(process.env.INITIAL_MONTHLY_CAP_USD || 30),
      usdKrwRate: Number(process.env.INITIAL_USD_KRW_RATE || 1400),
    },
  });
}

export async function getProfile() {
  const existing = await prisma.myProfile.findUnique({ where: { id: 1 } });
  if (existing) return existing;
  return prisma.myProfile.upsert({ where: { id: 1 }, update: {}, create: { id: 1 } });
}

export async function getWorkerState() {
  const existing = await prisma.workerState.findUnique({ where: { id: 1 } });
  if (existing) return existing;
  return prisma.workerState.upsert({ where: { id: 1 }, update: {}, create: { id: 1 } });
}

export type Settings = Awaited<ReturnType<typeof getSettings>>;
export type Profile = Awaited<ReturnType<typeof getProfile>>;
