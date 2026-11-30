// pure: views and format.js share one link order, and qheader carries the same views folder
const LINK_RANK = ["ticket", "pr", "ci", "page"];

export function linkRole(target) {
  const s = typeof target === "string" ? target : "";
  const url = URL.canParse(s) ? new URL(s) : null;
  if (url?.hostname === "linear.app") return "ticket";
  if (url?.hostname.replace(/^www\./, "") === "github.com") {
    const kind = url.pathname.split("/")[3];
    if (url.pathname.endsWith("/checks")) return "ci";
    return kind === "pull" ? "pr" : kind === "actions" || kind === "runs" || kind === "checks" ? "ci" : "";
  }
  return !url && /\.(?:html?|md)$/i.test(s) ? "page" : "";
}

const rankOf = (link) => {
  const i = LINK_RANK.indexOf(linkRole(link?.target));
  return i < 0 ? LINK_RANK.length : i;
};

// board links are stored newest first => a stable sort keeps the rest newest first
export const orderLinks = (links) => (Array.isArray(links) ? links : []).filter((l) => typeof l?.target === "string" && l.target)
  .map((l, i) => [rankOf(l), i, l]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(([, , l]) => l);

