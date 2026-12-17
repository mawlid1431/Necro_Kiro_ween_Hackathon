import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();
crons.interval("poll due feeds", { minutes: 5 }, internal.graves.pollDue, {});
crons.daily("prune old items", { hourUTC: 19, minuteUTC: 0 }, internal.items.prune, {}); // 3 AM in Malaysia
crons.daily("clear old rate limits", { hourUTC: 19, minuteUTC: 30 }, internal.rateLimits.clearOld, {});
crons.daily("refresh learning memory", { hourUTC: 18, minuteUTC: 0 }, internal.learning.refreshAll, {}); // 2 AM in Malaysia
crons.interval("mark stuck posts failed", { minutes: 15 }, internal.social.sweepStuck, {});
crons.daily("refresh instagram tokens", { hourUTC: 20, minuteUTC: 0 }, internal.socialNode.refreshInstagram, {});
// Keep organic analytics warm in the background; the Analytics tab also live-pulls on open.
crons.hourly("sync social analytics", { minuteUTC: 15 }, internal.analyticsNode.syncDue, {});
crons.daily("clear old MCP sign-in codes", { hourUTC: 19, minuteUTC: 45 }, internal.mcpOAuth.cleanup, {});
crons.interval("delete expired video uploads", { minutes: 15 }, internal.mcpVideo.sweepExpired, {}); // each also expires on its own after 1 hour
crons.interval("expire MCP upload links", { minutes: 15 }, internal.mcpUploadLink.sweepExpired, {});
crons.interval("purge old video renders", { hours: 1 }, internal.mcpVideoRender.sweepExpired, {});
crons.interval("move post media to Cloudinary", { minutes: 30 }, internal.mediaNode.offloadPending, {}); // retries; each upload moves on its own
crons.interval("delete post media nothing needs", { hours: 1 }, internal.media.sweep, {}); // posts and cancels also release theirs at once
crons.interval("retry unconfirmed Cloudinary deletes", { minutes: 30 }, internal.mediaNode.cleanupPending, {});
export default crons;
