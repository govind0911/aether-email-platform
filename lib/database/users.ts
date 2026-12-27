import { prisma } from "@/lib/database/prisma";
import type { GoogleProfile } from "@/lib/google/oauth";

export async function upsertGoogleUser(profile: GoogleProfile) {
  return prisma.user.upsert({
    where: { googleSub: profile.sub },
    create: { googleSub: profile.sub, email: profile.email, name: profile.name, image: profile.picture },
    update: { email: profile.email, name: profile.name, image: profile.picture },
  });
}

export async function getUserById(id: string) {
  return prisma.user.findUnique({ where: { id } });
}

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export async function updateTimezone(userId: string, timezone: string) {
  if (!isValidTimezone(timezone)) throw new Error("Unknown timezone");
  return prisma.user.update({ where: { id: userId }, data: { timezone } });
}
