"use strict";
/**
 * Turns the analysis into findings and setting suggestions, in plain words.
 */
const { first, num } = require("./settings");

const r1 = (v) => Math.round(v * 10) / 10;

function findings(a, cfg, insideOut = false) {
  const out = [];
  const add = (level, what, fix) => out.push({ level, what, ...fix ? { fix } : {} });
  const t = a.topology;
  const longest = Math.max(...a.size);
  if (longest < 3) {
    add("problem", `Only ${longest.toFixed(2)} mm across. It was probably exported in inches or metres.`, "Scale by 25.4 (inches) or 1000 (metres), or re-export in millimetres.");
    return out;
  }
  const bed = (cfg.printable_area || []).map((p) => p.split("x").map(Number));
  if (bed.length) {
    const w = Math.max(...bed.map((p) => p[0])) - Math.min(...bed.map((p) => p[0])), d = Math.max(...bed.map((p) => p[1])) - Math.min(...bed.map((p) => p[1])), h = num(cfg.printable_height);
    const flat = a.size[0] <= w && a.size[1] <= d || a.size[1] <= w && a.size[0] <= d;
    if (!flat || a.size[2] > h) add("problem", `At ${a.size.map(r1).join(" x ")} mm it doesn't fit the printer (${w} x ${d} x ${h} mm) this way up.`, "Turn it, scale it or cut it.");
  }
  if (t.openEdges) add(t.openEdges > 20 ? "problem" : "warning", `The surface has holes (${t.openEdges} open edges), so the slicer has to guess what's solid.`, "Repair it in BambuStudio (right-click > Fix Model on Windows) or in the CAD file.");
  if (t.nonManifoldEdges) add("warning", `${t.nonManifoldEdges} edges are shared by more than two faces, usually shapes that touch along a line or weren't joined.`, "Union the shapes in CAD with a small overlap (0.01 mm), or use Fix Model.");
  if (t.flippedEdges) add("warning", `Some faces point the wrong way (${t.flippedEdges} edges).`, "Use Fix Model, or fix the face order in CAD.");
  if (insideOut) add("warning", "The model is inside out. BambuStudio usually corrects this when it loads the file.", "If the preview looks hollow or wrong, use Fix Model or re-export it.");
  if (a.layers.islands.length) {
    const l = a.layers.islands;
    add("problem", `${l.length} area${l.length > 1 ? "s start" : " starts"} in mid-air (first at ${l[0].z} mm height, near x ${l[0].x}, y ${l[0].y}).`, "Needs support, or turn the model.");
  }
  if (a.overhang.area > 1) {
    const o = a.overhang;
    add(o.area > 25 ? "warning" : "note", `${r1(o.area)} mm² hangs over steeply enough to need support${o.flat > 1 ? `, ${r1(o.flat)} mm² of it flat (this can print without support only if it bridges between two sides)` : ""}.${o.onModel > 1 ? ` Support for ${r1(o.onModel)} mm² would stand on the model itself and can leave marks there.` : ""}`);
  }
  if (a.thin.thin > 0.5) {
    const lw = lineWidth(cfg);
    add(a.thin.single > 1 ? "problem" : "warning", `Walls around ${a.thin.min.toFixed(2)} mm (between ${r1(a.thin.z[0])} and ${r1(a.thin.z[1])} mm height).${a.thin.single > 1 ? ` ${r1(a.thin.single)} mm² is thinner than one ${lw} mm line and may be missing from the print.` : ` That's under two ${lw} mm lines.`}`, "Use the arachne wall generator, thicken the wall, or use a smaller nozzle.");
  }
  if (a.layers.firstLayerArea < 1) add("problem", "Almost nothing touches the bed.", "Turn it so a flat face is down.");
  else {
    const slim = a.size[2] / Math.max(0.1, Math.min(...a.layers.base));
    if (slim > 4) add("warning", `Tall and narrow: ${r1(a.size[2])} mm high on a base ${r1(Math.min(...a.layers.base))} mm wide. It can wobble or come loose.`, "Add a brim, or lay it down.");
    else if (a.layers.firstLayerArea < 40 && a.size[2] > 10) add("warning", `Small footprint: only ${r1(a.layers.firstLayerArea)} mm² touches the bed.`, "Add a brim.");
    const [bx, by] = a.layers.baseBox || [null, null];
    if (a.com && bx && (a.com[0] < bx[0] || a.com[0] > bx[1] || a.com[1] < by[0] || a.com[1] > by[1])) add("problem", "Its weight sits outside its base, so it would tip over.", "Turn it, or rely on support to hold it.");
  }
  if (a.stairs > 0.05 * a.area) add("note", `${Math.round(a.stairs / a.area * 100)}% of the surface slopes gently upward, where layer lines show most.`, "Thinner layers there help: use a finer layer height, or BambuStudio's variable layer height tool.");
  if (t.shells > 1) add("note", `Made of ${t.shells} separate shells. Fine if they overlap or are meant to be separate.`);
  return out;
}
const lineWidth = (cfg) => {
  const v = num(cfg.outer_wall_line_width) || num(cfg.line_width) || 0;
  return /%/.test(String(first(cfg.outer_wall_line_width))) || !v ? r1(num(cfg.nozzle_diameter) * 1.05 * 100) / 100 : v;
};

/** The settings suggestions() may change. Nothing else is accepted from the page. */
const SUGGESTED = ["enable_support", "support_type", "support_on_build_plate_only", "support_interface_top_layers", "wall_generator", "brim_type", "brim_width", "layer_height", "seam_position", "wall_loops", "sparse_infill_density", "sparse_infill_pattern"];

function suggestions(a, cfg, goal = "clean") {
  const out = [];
  const put = (key, value, why) => {
    if (String(first(cfg[key])) !== String(value)) out.push({ key, value, now: first(cfg[key]) ?? null, why });
  };
  const lh = num(cfg.layer_height), nozzle = num(cfg.nozzle_diameter) || 0.4;
  const needs = a.layers.islands.length > 0 || a.overhang.area > 25;
  if (needs) {
    put("enable_support", "1", a.layers.islands.length ? "parts start in mid-air" : "large steep overhangs; skip this if they're clean bridges");
    const flatShare = a.overhang.flat / Math.max(1, a.overhang.area);
    put("support_type", flatShare > 0.6 && a.overhang.onModel < 0.3 * a.overhang.area ? "normal(auto)" : "tree(auto)", flatShare > 0.6 ? "large flat undersides come out smoother on normal support" : "tree support touches the model less and comes off easier");
    if (a.overhang.onModel > 0.3 * a.overhang.area) put("support_on_build_plate_only", "0", "some overhangs can only be reached from the model itself");
    if (goal === "clean") {
      put("support_interface_top_layers", "3", "a denser top on the support leaves a smoother underside");
    }
  } else if (String(first(cfg.enable_support)) === "1" && a.overhang.area < 5) put("enable_support", "0", "nothing here needs support this way up");
  if (a.thin.thin > 0.5) put("wall_generator", "arachne", "varies line width so thin walls and details are filled properly");
  const slim = a.size[2] / Math.max(0.1, Math.min(...a.layers.base));
  if (slim > 4 || a.layers.firstLayerArea < 40 && a.size[2] > 10) {
    put("brim_type", "outer_only", "more grip for a small or narrow base");
    put("brim_width", slim > 8 ? "8" : "5", "more grip for a small or narrow base");
  }
  if (goal === "clean") {
    if (a.stairs > 0.05 * a.area && lh > nozzle * 0.4) put("layer_height", String(+(nozzle * 0.3).toFixed(2)), "smaller steps on gently sloping surfaces (prints slower)");
    if (!["aligned", "back"].includes(first(cfg.seam_position))) put("seam_position", "aligned", "keeps the seam in one line instead of scattered dots");
  }
  if (goal === "strong") {
    put("wall_loops", String(Math.max(4, num(cfg.wall_loops) || 0)), "walls add more strength than infill");
    if (num(cfg.sparse_infill_density) < 25) put("sparse_infill_density", "25%", "stiffer core");
    if (!["gyroid", "cubic"].includes(first(cfg.sparse_infill_pattern))) put("sparse_infill_pattern", "gyroid", "similar strength in every direction");
  }
  if (goal === "fast" && lh < nozzle * 0.6) put("layer_height", String(+(nozzle * 0.6).toFixed(2)), "fewer layers");
  return out;
}

module.exports = { findings, suggestions, SUGGESTED, lineWidth };
