// The desktop app corrects plot-search spelling in a Node worker with a
// Hunspell dictionary. On TV we skip it: search still works without it.
module.exports = { correctPlotSpelling: async () => undefined };
