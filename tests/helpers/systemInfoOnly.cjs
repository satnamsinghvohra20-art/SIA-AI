// Restrict this isolated speech test to a single read-only system action.
const allowed = require("../../desktop-companion/actionPolicy");
allowed.clear();
allowed.add("get_system_info");
