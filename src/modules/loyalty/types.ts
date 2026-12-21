export type ProgramInput = {
  isActive: boolean;
  mode: "VISIT" | "SPEND";
  points: number;
  spendStepCents: number;
  silverPoints?: number;
  goldPoints?: number;
  vipPoints?: number;
  expiryDays?: number;
};
export const defaultProgram: ProgramInput = {
  isActive: false,
  mode: "VISIT",
  points: 1,
  spendStepCents: 10000,
  silverPoints: 100,
  goldPoints: 300,
  vipPoints: 600,
  expiryDays: 0,
};

export const tierNames = ["Bronce", "Plata", "Oro", "VIP"] as const;
export function loyaltyTier(
  balance: number,
  program: Pick<ProgramInput, "silverPoints" | "goldPoints" | "vipPoints"> | null | undefined,
) {
  if (!program) return 0;
  return balance >= (program.vipPoints ?? 600)
    ? 3
    : balance >= (program.goldPoints ?? 300)
      ? 2
      : balance >= (program.silverPoints ?? 100)
        ? 1
        : 0;
}
