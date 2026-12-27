/**
 * Where the store is, for a store that is a file of this server. Apart from `provider-type.ts`, which imports nothing.
 */
import { storageLocation } from "@/lib/data-dir";
import { getStorageProviderType } from "./provider-type";

/** The store file as an absolute path, null where no file of this server holds the store. */
export function storeFile(): string | null {
  const { storageFile, libredbFile } = storageLocation();
  switch (getStorageProviderType()) {
    case "sqlite":
      return storageFile;
    case "libredb":
      return libredbFile;
    default:
      return null;
  }
}
