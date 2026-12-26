ALTER TABLE students ADD COLUMN qr_token TEXT;
UPDATE students SET qr_token = lower(hex(randomblob(16))) WHERE qr_token IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_students_qr_token ON students(qr_token);
