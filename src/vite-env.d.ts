/// <reference types="vite/client" />
interface ImportMetaEnv {
  /** "supabase" switches the app to database mode; anything else (or unset) is the in-browser demo. */
  readonly VITE_DATA_MODE?: string;
  readonly VITE_SUPABASE_URL?: string;
  readonly VITE_SUPABASE_ANON_KEY?: string;
}
