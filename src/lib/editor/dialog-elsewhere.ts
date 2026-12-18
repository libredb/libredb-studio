/**
 * Why a dialog's statement (Import, Test Data) ran nothing: another connection is the open one now than the one its
 * dialog was opened on, because the connection list closed or replaced that one while the dialog was open, or because the
 * dialog was opened while none was open. Drawn on the tab, as a refused statement is, and handed to the dialog's
 * failure channel where it has one. Drawn only while a connection is open, so "open now" is always true where it is read.
 *
 * One sentence for both shells: the embedded workspace's adapter (`src/workspace/hooks/use-query-adapter.ts`) and the
 * standalone editor's `useQueryExecution` answer the same case with it.
 */
export const DIALOG_ELSEWHERE_SENTENCE =
  "This statement was not run: the connection open now is not the one its dialog was opened on. Open the connection it is meant for and run it from a dialog opened there.";
