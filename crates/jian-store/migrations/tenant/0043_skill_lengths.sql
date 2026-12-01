-- How long a skill is, is for who wrote it. What is left is that it says something.
ALTER TABLE skills
    DROP CONSTRAINT skills_description_check,
    ADD CONSTRAINT skills_description_check CHECK (btrim(description) <> ''),
    DROP CONSTRAINT skills_instructions_check,
    ADD CONSTRAINT skills_instructions_check CHECK (btrim(instructions) <> ''),
    DROP CONSTRAINT skills_license_check;
