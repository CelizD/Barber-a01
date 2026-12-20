const COMPROMISED_PASSWORDS = new Set([
  "admin123!",
  "owner123!",
  "barber123!",
  "client123!",
  "password123!",
  "qwerty123!",
  "vorantheus123!",
  "1234567890!",
]);

export interface PasswordValidationResult {
  valid: boolean;
  errors: string[];
}

export function validateStrongPassword(password: string): PasswordValidationResult {
  const errors: string[] = [];

  if (password.length < 10) {
    errors.push("Debe tener al menos 10 caracteres.");
  }
  if (!/[A-Z]/.test(password)) {
    errors.push("Debe incluir al menos una letra mayúscula.");
  }
  if (!/[a-z]/.test(password)) {
    errors.push("Debe incluir al menos una letra minúscula.");
  }
  if (!/[0-9]/.test(password)) {
    errors.push("Debe incluir al menos un número.");
  }
  if (!/[^A-Za-z0-9]/.test(password)) {
    errors.push("Debe incluir al menos un símbolo (ej. !@#$%).");
  }
  if (COMPROMISED_PASSWORDS.has(password.trim().toLowerCase())) {
    errors.push("Esta contraseña es común o de demostración y no está permitida.");
  }

  return { valid: errors.length === 0, errors };
}
