CREATE TABLE IF NOT EXISTS user_phone_numbers (
    id BIGSERIAL PRIMARY KEY,
    firebase_uid TEXT NOT NULL UNIQUE,
    phone_country_code TEXT NOT NULL,
    phone_number TEXT NOT NULL,
    phone_normalized TEXT NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

WITH normalized_profiles AS (
    SELECT
        firebase_uid,
        phone_country_code,
        phone_number,
        '+' || regexp_replace(phone_country_code, '[^0-9]', '', 'g') ||
            ltrim(regexp_replace(phone_number, '[^0-9]', '', 'g'), '0') AS phone_normalized
    FROM user_profiles
    WHERE NULLIF(TRIM(phone_country_code), '') IS NOT NULL
      AND NULLIF(TRIM(phone_number), '') IS NOT NULL
), valid_profiles AS (
    SELECT *
    FROM normalized_profiles
    WHERE phone_normalized ~ '^\+[1-9][0-9]{7,14}$'
), unique_profile_phones AS (
    SELECT DISTINCT ON (phone_normalized) *
    FROM valid_profiles
    ORDER BY phone_normalized, firebase_uid
)
INSERT INTO user_phone_numbers (
    firebase_uid,
    phone_country_code,
    phone_number,
    phone_normalized
)
SELECT
    firebase_uid,
    phone_country_code,
    phone_number,
    phone_normalized
FROM unique_profile_phones
ON CONFLICT DO NOTHING;