ALTER TABLE dashboard_settings
  ADD COLUMN profile text NOT NULL DEFAULT 'Philthy_Mofo',
  ADD COLUMN profile_token uuid NOT NULL DEFAULT gen_random_uuid();
