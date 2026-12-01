-- Version 2 marks profiles created from a human-readable recovery phrase.
-- The encrypted record format itself remains unchanged.
alter table public.user_crypto_profiles
  drop constraint user_crypto_profiles_crypto_version_check,
  add constraint user_crypto_profiles_crypto_version_check check (crypto_version in (1, 2));
