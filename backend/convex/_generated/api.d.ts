/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as admin from "../admin.js";
import type * as aiNode from "../aiNode.js";
import type * as aiUsage from "../aiUsage.js";
import type * as analytics from "../analytics.js";
import type * as analyticsNode from "../analyticsNode.js";
import type * as apiKeys from "../apiKeys.js";
import type * as askNode from "../askNode.js";
import type * as captionNode from "../captionNode.js";
import type * as circle from "../circle.js";
import type * as covens from "../covens.js";
import type * as covensNode from "../covensNode.js";
import type * as crons from "../crons.js";
import type * as dashboard from "../dashboard.js";
import type * as doctor from "../doctor.js";
import type * as doctorNode from "../doctorNode.js";
import type * as drafts from "../drafts.js";
import type * as feedsNode from "../feedsNode.js";
import type * as graves from "../graves.js";
import type * as grimoireNode from "../grimoireNode.js";
import type * as grimoires from "../grimoires.js";
import type * as http from "../http.js";
import type * as items from "../items.js";
import type * as kindred from "../kindred.js";
import type * as learning from "../learning.js";
import type * as lib_auth from "../lib/auth.js";
import type * as lib_ladder from "../lib/ladder.js";
import type * as mcp from "../mcp.js";
import type * as mcpAgent from "../mcpAgent.js";
import type * as mcpOAuth from "../mcpOAuth.js";
import type * as mcpOAuthNode from "../mcpOAuthNode.js";
import type * as mcpQuality from "../mcpQuality.js";
import type * as mcpUploadLink from "../mcpUploadLink.js";
import type * as mcpUploadLinkNode from "../mcpUploadLinkNode.js";
import type * as mcpVideo from "../mcpVideo.js";
import type * as mcpVideoNode from "../mcpVideoNode.js";
import type * as mcpVideoRender from "../mcpVideoRender.js";
import type * as mcpVideoRenderNode from "../mcpVideoRenderNode.js";
import type * as mcpWrite from "../mcpWrite.js";
import type * as mcpWriteNode from "../mcpWriteNode.js";
import type * as media from "../media.js";
import type * as mediaNode from "../mediaNode.js";
import type * as omens from "../omens.js";
import type * as omensNode from "../omensNode.js";
import type * as opinionNode from "../opinionNode.js";
import type * as opinions from "../opinions.js";
import type * as providerHealth from "../providerHealth.js";
import type * as quality from "../quality.js";
import type * as qualityNode from "../qualityNode.js";
import type * as rateLimits from "../rateLimits.js";
import type * as seances from "../seances.js";
import type * as seed from "../seed.js";
import type * as seedCircle from "../seedCircle.js";
import type * as seedNode from "../seedNode.js";
import type * as social from "../social.js";
import type * as socialNode from "../socialNode.js";
import type * as usage from "../usage.js";
import type * as users from "../users.js";
import type * as voice from "../voice.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  admin: typeof admin;
  aiNode: typeof aiNode;
  aiUsage: typeof aiUsage;
  analytics: typeof analytics;
  analyticsNode: typeof analyticsNode;
  apiKeys: typeof apiKeys;
  askNode: typeof askNode;
  captionNode: typeof captionNode;
  circle: typeof circle;
  covens: typeof covens;
  covensNode: typeof covensNode;
  crons: typeof crons;
  dashboard: typeof dashboard;
  doctor: typeof doctor;
  doctorNode: typeof doctorNode;
  drafts: typeof drafts;
  feedsNode: typeof feedsNode;
  graves: typeof graves;
  grimoireNode: typeof grimoireNode;
  grimoires: typeof grimoires;
  http: typeof http;
  items: typeof items;
  kindred: typeof kindred;
  learning: typeof learning;
  "lib/auth": typeof lib_auth;
  "lib/ladder": typeof lib_ladder;
  mcp: typeof mcp;
  mcpAgent: typeof mcpAgent;
  mcpOAuth: typeof mcpOAuth;
  mcpOAuthNode: typeof mcpOAuthNode;
  mcpQuality: typeof mcpQuality;
  mcpUploadLink: typeof mcpUploadLink;
  mcpUploadLinkNode: typeof mcpUploadLinkNode;
  mcpVideo: typeof mcpVideo;
  mcpVideoNode: typeof mcpVideoNode;
  mcpVideoRender: typeof mcpVideoRender;
  mcpVideoRenderNode: typeof mcpVideoRenderNode;
  mcpWrite: typeof mcpWrite;
  mcpWriteNode: typeof mcpWriteNode;
  media: typeof media;
  mediaNode: typeof mediaNode;
  omens: typeof omens;
  omensNode: typeof omensNode;
  opinionNode: typeof opinionNode;
  opinions: typeof opinions;
  providerHealth: typeof providerHealth;
  quality: typeof quality;
  qualityNode: typeof qualityNode;
  rateLimits: typeof rateLimits;
  seances: typeof seances;
  seed: typeof seed;
  seedCircle: typeof seedCircle;
  seedNode: typeof seedNode;
  social: typeof social;
  socialNode: typeof socialNode;
  usage: typeof usage;
  users: typeof users;
  voice: typeof voice;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
