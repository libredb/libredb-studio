/**
 * The sentences the Sparkplug B provider's answers carry beside a value or an object: what the tree says instead of
 * claiming a node is online, and what a row says about where its value came from.
 *
 * THE WORDING AVOIDS TWO CLAIMS ON PURPOSE. The Sparkplug Trademark Guidelines 1.0 count
 * "Sparkplug" and "Sparkplug Compatible" among the Sparkplug Marks, and "Sparkplug Compatible" is
 * limited to products that pass the TCK. Nothing here says this product is a Sparkplug Host
 * Application either: a Host Application MUST publish STATE (specification 1.4.1, 10.1.2), and
 * this provider publishes nothing at all.
 */

/**
 * What the tree says instead of claiming a node is online.
 *
 * MEASURED on 2026-10-13 against Eclipse Mosquitto 2.1.2 and HiveMQ CE 2026.5, both with their
 * Sparkplug Aware plugins: a death does NOT remove the stored birth certificate, and a rebirth
 * replaces it. So the presence of a definition says nothing about whether the node is up, and
 * "online" is not a word this provider can honestly use.
 */
export const SPARKPLUG_NOT_SEEN =
  "Not seen in this read. An edge node that published nothing during the window and has a stored " +
  "birth certificate looks the same as one that is running and quiet, so this is not evidence that " +
  "it is gone.";

/** What the panel says for a value whose alias no birth certificate in hand defines. */
export const SPARKPLUG_UNRESOLVED_ALIAS =
  "This value arrived under an alias with no birth certificate to name it. A data message carries " +
  "the alias and not the name, so the name and the datatype come with the next birth.";

/** What the panel says beside a value taken from a stored birth certificate. */
export const SPARKPLUG_BIRTH_TIME_VALUE =
  "A birth-time value, from the copy the broker had stored. The specification says a stored " +
  "certificate's values cannot be expected to be the current ones.";

/**
 * What the panel says beside a value that came from a LIVE birth certificate rather than from a data
 * message in the window.
 *
 * Separate from the stored sentence on purpose: a stored certificate's values cannot be expected to
 * be current (10.1.4), while a live birth's values are the node's own current ones (4.1.1). Both are
 * birth-time values and only one of them is doubtful.
 */
export const SPARKPLUG_LIVE_BIRTH_VALUE =
  "The value the edge node published in its birth certificate, which 4.1.1 requires to be the " +
  "current one at that moment. No data message in this window carried a newer one.";
