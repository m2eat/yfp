-- The name the site shows in its title, sign-in screen and sidebar; null shows the default.
ALTER TABLE "tenants" ADD COLUMN "site_name" text;