import { Raw, QueryFailedError } from 'typeorm';

export function sanitizeName(input: string): string {
  return input.trim().replace(/\s+/g, ' ');
}

export function stripInvisible(text: string): string {
  return text.replace(/\p{Default_Ignorable_Code_Point}/gu, '');
}

// The acute accent goes before NFKC, which would split it; letters keep their accents.
export function plainCellText(text: string): string {
  return sanitizeName(
    stripInvisible(text)
      .replace(/[‘’‛ʻʼ′´`]/g, "'")
      .normalize('NFKC')
      .replace(/[\p{Pd}−⁃]/gu, '-'),
  );
}

export function normalizedNameSql(alias: string): string {
  return `LOWER(regexp_replace(BTRIM(${alias}), '\\s+', ' ', 'g'))`;
}

export function normalizedNameWhere(name: string) {
  return Raw((alias) => `${normalizedNameSql(alias)} = LOWER(:name)`, { name });
}

export function isUniqueViolation(error: unknown): boolean {
  return hasDriverCode(error, '23505');
}

export function isDeadlock(error: unknown): boolean {
  return hasDriverCode(error, '40P01');
}

function hasDriverCode(error: unknown, code: string): boolean {
  if (!(error instanceof QueryFailedError)) {
    return false;
  }

  const driverError = error.driverError as { code?: string } | undefined;
  return driverError?.code === code;
}
