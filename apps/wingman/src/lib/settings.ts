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

/** The default profile (created on first use). */
export async function getDefaultProfile() {
  const def =
    (await prisma.myProfile.findFirst({ where: { isDefault: true }, orderBy: { id: "asc" } })) ??
    (await prisma.myProfile.findFirst({ orderBy: { id: "asc" } }));
  if (def) return def.isDefault ? def : prisma.myProfile.update({ where: { id: def.id }, data: { isDefault: true } });
  return prisma.myProfile.create({ data: { label: "Main", isDefault: true } });
}

/** A specific profile, or the default when `id` is missing / deleted. */
export async function getProfile(id?: number | null) {
  if (id) {
    const p = await prisma.myProfile.findUnique({ where: { id } });
    if (p) return p;
  }
  return getDefaultProfile();
}

export async function listProfiles() {
  await getDefaultProfile();
  return prisma.myProfile.findMany({
    orderBy: [{ isDefault: "desc" }, { id: "asc" }],
    include: { _count: { select: { contacts: { where: { archived: false } } } } },
  });
}

export async function getWorkerState() {
  const existing = await prisma.workerState.findUnique({ where: { id: 1 } });
  if (existing) return existing;
  return prisma.workerState.upsert({ where: { id: 1 }, update: {}, create: { id: 1 } });
}

export type Settings = Awaited<ReturnType<typeof getSettings>>;
export type Profile = Awaited<ReturnType<typeof getProfile>>;
