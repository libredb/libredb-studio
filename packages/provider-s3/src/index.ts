/**
 * The package's entry: the provider record over S3's manifest, its implementation, which reads S3-compatible object
 * storage over the SDK's byte transport, every socket through the egress service the call hands it, and its function
 * table (`functions.ts`), the readers of the s3api language's data and the dialect's two request functions. The entry
 * holds the record, the manifest and the function table; the Parquet driver, hyparquet and hyparquet-compressors,
 * loads on the first Parquet preview (`preview-parquet.ts`, the boot budget rule of build-steps.mjs). Built once, so
 * the implementation's limiter table serves every session of the process.
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { S3_FUNCTIONS } from "./functions";
import { s3ProviderImpl } from "./provider";

export default defineProvider(manifest, s3ProviderImpl(), S3_FUNCTIONS);
