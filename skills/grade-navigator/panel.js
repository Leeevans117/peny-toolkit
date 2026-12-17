/* Grade Navigator tile: opens the navigator panel (navigator/, its own <Extension> in
 * CSXS/manifest.xml, so it docks on its own under the Program Monitor). */
module.exports = function (api) {
  return {
    actions: {
      open: function () {
        try { window.__adobe_cep__.requestOpenExtension("com.peny.toolkit.navigator", ""); }
        catch (e) { return Promise.resolve({ ok: false, error: "Could not open it: " + e.message + ". Use Window > Extensions > Peny Grade Navigator." }); }
        return Promise.resolve({ ok: true, summary: "Opened Peny Grade Navigator. Dock it under the Program Monitor (it is also in Window > Extensions). If it is missing, quit and reopen Premiere once." });
      }
    }
  };
};
