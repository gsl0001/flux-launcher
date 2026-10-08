import { invoke } from "@tauri-apps/api/core";

/** Start at sign-in. Goes through `startup.rs`, which uses the Run key for the
 *  MSI build and the manifest's startup task for the Microsoft Store build. */
export const isEnabled = () => invoke<boolean>("autostart_is_enabled");
export const enable = () => invoke<void>("autostart_enable");
export const disable = () => invoke<void>("autostart_disable");
