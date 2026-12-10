/**
 * What the build hands the driver's lib/index.js in place of its native loader, lib/native.js (build-steps.mjs, fact
 * 2): every name lib/index.js reads from that loader, each a function that throws, and `native`, the loader's own
 * record of them. The driver reaches one of them only for an attach, a create or a drop whose options ask for the
 * native driver (`native` or `embedded`), which this package never sets (src/connection.ts), so in this package each
 * throw is a defect named, never a path taken. The native loader would `require` a module named by an environment
 * variable or computed from the script's directory; this module loads nothing.
 */
"use strict";

const NATIVE_ABSENT =
  "The native Firebird driver is not part of this package: it attaches over the wire protocol only.";

function absent() {
  throw new Error(NATIVE_ABSENT);
}

exports.NATIVE_ABSENT = NATIVE_ABSENT;
exports.hasNativeDriver = absent;
exports.loadNativeDriver = absent;
exports.attachNative = absent;
exports.createNative = absent;
exports.attachOrCreateNative = absent;
exports.dropNative = absent;
exports.poolNative = absent;
exports.native = Object.freeze({
  isAvailable: absent,
  loadDriver: absent,
  attach: absent,
  create: absent,
  attachOrCreate: absent,
  drop: absent,
  pool: absent,
  attachAsync: absent,
});
