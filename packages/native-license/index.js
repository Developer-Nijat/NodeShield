'use strict';

// Phase 4+ will replace this with a real C++ addon. For Phase 1–3, the sample
// app does not call into this module; the export is here only so other
// packages can import the name without breaking when the addon is absent.
module.exports = {
  validateLicense() {
    throw new Error('native-license addon is not built yet (Phase 4+).');
  },
};
