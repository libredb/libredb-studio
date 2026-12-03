/**
 * The words the record answers where a figure of the agent would otherwise be.
 *
 * The labels Studio draws for SNMP (the entity and row names, every control that is not offered and why) are the
 * manifest's presentation, which Studio reads before a connection opens; what stays here is the sentence the overview
 * answers in place of a count it has no evidence for.
 */

/**
 * Shown where a count of the agent's instances would otherwise be.
 *
 * Measured against Net-SNMP snmpd 5.9.4 on 13 October 2026: a read outside the agent's view is
 * indistinguishable from absence, returning noSuchObject per varbind on a Get and stepping over
 * to endOfMibView on a GetNext, with no authorizationError anywhere. So a zero here would be a
 * claim this provider has no evidence for.
 */
export const SNMP_NO_COUNT =
  "Instance counts are not read from the agent. The object tree counts the definitions in the MIB modules this " +
  "build carries, and a read the agent refuses looks exactly like one that found nothing, so no instance count " +
  "is shown rather than one that might be wrong.";
