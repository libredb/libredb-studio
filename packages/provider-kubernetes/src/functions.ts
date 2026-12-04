/**
 * The package's function table: by engine id, then by the name the manifest states at a function slot. Kubernetes'
 * one engine exports the confirmation reader of kubectl (`confirmation.ts`), the reader of its text request form
 * (`request-reader.ts`), the check of its recommendation card (`card.ts`), the reader of a pasted kubeconfig, the
 * connection dialog's import (`kubeconfig-import.ts`), and its dialect's three request functions
 * (`generators.ts`): the tree click's, Generate Command's and the declared row actions'. Studio's host calls a function of the table on its server, never through
 * the record.
 */
import { kubectlResourcesCardCheck } from "./card";
import { kubectlConfirmation } from "./confirmation";
import { kubectlRowActionQuery, kubectlSelectQuery, kubectlTableQuery } from "./generators";
import { importKubeconfig } from "./kubeconfig-import";
import { readKubectlAgentRequest } from "./request-reader";

export const KUBERNETES_FUNCTIONS = Object.freeze({
  kubernetes: Object.freeze({
    importKubeconfig,
    kubectlAgentRequest: readKubectlAgentRequest,
    kubectlConfirmation,
    kubectlResourcesCardCheck,
    kubectlTableQuery,
    kubectlSelectQuery,
    kubectlRowActionQuery,
  }),
});
