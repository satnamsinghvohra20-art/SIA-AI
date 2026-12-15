function isAutomaticRoutingRequest({ forceModel, forceCategory } = {}) {
  return !forceModel && (!forceCategory || forceCategory === "auto" || forceCategory === "auto_300");
}

function shouldAttemptFastDispatch({ forceModel, forceCategory } = {}) {
  return !forceModel && (isAutomaticRoutingRequest({ forceCategory }) || forceCategory === "device_control");
}

module.exports = { isAutomaticRoutingRequest, shouldAttemptFastDispatch };
