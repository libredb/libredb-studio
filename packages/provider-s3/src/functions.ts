/**
 * The record's function table: the functions the s3 engine's manifest names, the two readers of the s3api language's
 * data (`language.ts`), the agent's request reader and the confirmation reader. Studio's host calls a function of the
 * table on its server, never through the record.
 */
import { readS3apiAgentRequest, s3Confirmation } from "./language";

export const S3_FUNCTIONS = {
  s3: {
    s3apiAgentRequest: readS3apiAgentRequest,
    s3Confirmation,
  },
};
