export const passwordMinimumLength = 15

type PasswordAssessment = {
  hasMinimumLength: boolean
  includesEmail: boolean
  hasVisibleCharacters: boolean
}

export const assessPassword = (password: string, email: string): PasswordAssessment => {
  const normalizedEmail = email.trim().toLocaleLowerCase()
  const hasMinimumLength = password.length >= passwordMinimumLength
  const includesEmail = normalizedEmail.length > 0 && password.toLocaleLowerCase().includes(normalizedEmail)
  const hasVisibleCharacters = password.trim().length > 0
  return { hasMinimumLength, includesEmail, hasVisibleCharacters }
}

export const passwordPolicyMessage = (assessment: PasswordAssessment) => {
  if (!assessment.hasMinimumLength) return `Use at least ${passwordMinimumLength} characters.`
  if (!assessment.hasVisibleCharacters) return 'Use words, numbers, or symbols instead of spaces alone.'
  if (assessment.includesEmail) return 'Choose a password that does not contain your email address.'
  return ''
}
