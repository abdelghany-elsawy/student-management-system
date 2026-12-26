-- Student SaaS (Cloudflare D1 / SQLite) — initial schema
-- Ids are TEXT (uuid v4). Timestamps are INTEGER epoch milliseconds (UTC).
-- Civil dates (session date, billing period) are TEXT 'YYYY-MM-DD' in the tenant timezone.

CREATE TABLE tenants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'TRIAL',
  created_at INTEGER NOT NULL,
  restricted_at INTEGER,
  archived_at INTEGER
);

CREATE TABLE tenant_settings (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  grace_period_days INTEGER NOT NULL DEFAULT 5,
  archive_after_restricted_days INTEGER NOT NULL DEFAULT 180,
  student_billing_cycle_type TEXT NOT NULL DEFAULT 'CALENDAR_MONTH',
  block_attendance_for_unpaid_students INTEGER NOT NULL DEFAULT 0,
  attendance_edit_window_days INTEGER NOT NULL DEFAULT 2,
  sms_mode TEXT NOT NULL DEFAULT 'TEST'
);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  full_name TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_users_tenant ON users(tenant_id);

CREATE TABLE super_admins (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE class_groups (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  default_monthly_price REAL NOT NULL DEFAULT 0,
  archived_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_groups_tenant ON class_groups(tenant_id, archived_at);

CREATE TABLE class_group_days (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  class_group_id TEXT NOT NULL REFERENCES class_groups(id) ON DELETE CASCADE,
  day_of_week TEXT NOT NULL
);
CREATE INDEX idx_group_days_group ON class_group_days(class_group_id);

CREATE TABLE guardians (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL,
  archived_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_guardians_tenant ON guardians(tenant_id, archived_at);

CREATE TABLE guardian_phones (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  guardian_id TEXT NOT NULL REFERENCES guardians(id) ON DELETE CASCADE,
  phone_number TEXT NOT NULL,
  is_primary INTEGER NOT NULL DEFAULT 0,
  label TEXT,
  archived_at INTEGER
);
CREATE INDEX idx_phones_guardian ON guardian_phones(guardian_id);

CREATE TABLE students (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL,
  class_group_id TEXT NOT NULL REFERENCES class_groups(id),
  guardian_id TEXT NOT NULL REFERENCES guardians(id),
  archived_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_students_tenant ON students(tenant_id, archived_at);
CREATE INDEX idx_students_group ON students(class_group_id);

CREATE TABLE payment_records (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  amount REAL NOT NULL,
  paid_at INTEGER NOT NULL,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  note TEXT,
  created_by TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_payments_tenant ON payment_records(tenant_id, period_start);
CREATE INDEX idx_payments_student ON payment_records(student_id, period_start);

CREATE TABLE billing_records (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  active_student_count INTEGER NOT NULL,
  price_per_student REAL NOT NULL,
  amount_due REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING',
  confirmed_at INTEGER,
  confirmed_by TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (tenant_id, period_start)
);

CREATE TABLE attendance_sessions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  class_group_id TEXT NOT NULL REFERENCES class_groups(id),
  session_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'DRAFT',
  finalized_at INTEGER,
  reopened_at INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (class_group_id, session_date)
);
CREATE INDEX idx_sessions_tenant_date ON attendance_sessions(tenant_id, session_date);

CREATE TABLE attendance_records (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  session_id TEXT NOT NULL REFERENCES attendance_sessions(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  note TEXT,
  updated_at INTEGER NOT NULL,
  UNIQUE (session_id, student_id)
);
CREATE INDEX idx_records_student ON attendance_records(student_id);

CREATE TABLE sms_type_settings (
  tenant_id TEXT NOT NULL,
  message_type TEXT NOT NULL,
  mode TEXT NOT NULL,
  PRIMARY KEY (tenant_id, message_type)
);

CREATE TABLE sms_requests (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  student_id TEXT,
  attendance_record_id TEXT,
  message_type TEXT NOT NULL,
  phone TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING',
  attempts INTEGER NOT NULL DEFAULT 0,
  provider_message_id TEXT,
  error TEXT,
  created_at INTEGER NOT NULL,
  sent_at INTEGER,
  UNIQUE (attendance_record_id, message_type)
);
CREATE INDEX idx_sms_tenant_status ON sms_requests(tenant_id, status);

CREATE TABLE sms_attempts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  sms_request_id TEXT NOT NULL REFERENCES sms_requests(id) ON DELETE CASCADE,
  attempt_no INTEGER NOT NULL,
  status TEXT NOT NULL,
  response TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE assessment_categories (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  class_group_id TEXT NOT NULL REFERENCES class_groups(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  max_score REAL NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE assessments (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  class_group_id TEXT NOT NULL REFERENCES class_groups(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  assessed_on TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE assessment_results (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  assessment_id TEXT NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
  category_id TEXT NOT NULL REFERENCES assessment_categories(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  score REAL NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (assessment_id, category_id, student_id)
);

CREATE TABLE student_notes (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_by TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE audit_logs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  action TEXT NOT NULL,
  old_value TEXT,
  new_value TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_audit_tenant ON audit_logs(tenant_id, created_at);

CREATE TABLE rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
);
