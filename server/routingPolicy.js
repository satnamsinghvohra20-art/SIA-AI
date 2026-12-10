function isAutomaticRoutingRequest({ forceModel, forceCategory } = {}) {
  return !forceModel && (!forceCategory || forceCategory === "auto" || forceCategory === "auto_300");
}

module.exports = { isAutomaticRoutingRequest };
