import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
const env = (key: string) => Deno.env.get(key) || "";
const required = (key: string) => { const value = env(key); if (!value) throw new Error("Missing configuration: " + key); return value; };
const json = (body: unknown, status = 200) => Response.json(body, {status});
async function api(url: string, token: string, body?: unknown) {
  const response = await fetch(url, {
    method: body === undefined ? "GET" : "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error("Social API HTTP " + response.status);
  return await response.json();
}
const clip = (s: string, n: number) => Array.from(s).slice(0,n).join("");
Deno.serve(async (req) => {
  if (req.method !== "POST") return json({error:"Method not allowed"},405);
  const secret = env("SOCIAL_WORKER_SECRET");
  if (!secret || req.headers.get("x-worker-secret") !== secret) return json({error:"Unauthorized"},401);
  let platform: string;
  try { platform = (await req.json()).platform; } catch { return json({error:"Invalid JSON"},400); }
  if (!["pinterest","instagram"].includes(platform)) return json({error:"Invalid platform"},400);
  const db = createClient(required("SUPABASE_URL"), required("SUPABASE_SERVICE_ROLE_KEY"), {auth:{persistSession:false}});
  // Validate credentials before claiming a job.
  let token: string, base = "", boards: Record<string,string> = {};
  try {
    if (platform === "pinterest") {
      token = required("PINTEREST_ACCESS_TOKEN");
      boards = JSON.parse(required("PINTEREST_BOARD_IDS"));
      if (!boards.default) throw new Error("Missing default board");
    } else {
      token = required("INSTAGRAM_ACCESS_TOKEN");
      const version = required("INSTAGRAM_API_VERSION"), id = required("INSTAGRAM_USER_ID");
      if (!/^v\d+\.\d+$/.test(version) || !/^\d+$/.test(id)) throw new Error("Invalid Instagram configuration");
      base = "https://graph.instagram.com/" + version + "/" + id;
    }
  } catch { return json({error:"Platform configuration incomplete"},503); }
  const {data: jobs,error: claimError} = await db.rpc("claim_social_job",{p_platform:platform});
  if (claimError) return json({error:"Queue claim failed"},500);
  const job = jobs?.[0];
  if (!job) return json({status:"empty"});
  let remoteId = "";
  try {
    const {data:p,error} = await db.from("products").select("name,category,subcategory,image_url").eq("id",job.product_id).single();
    if (error || !p?.image_url) throw new Error("Product or photo unavailable");
    const image = new URL(p.image_url), storage = new URL(required("SUPABASE_URL"));
    if (image.origin !== storage.origin || !image.pathname.startsWith("/storage/v1/object/public/product-photos/")) throw new Error("Photo is not in approved public storage");
    const name = String(p.name || "Signature Jewellery");
    const desc = [name,p.category,p.subcategory,"Aabhushan Sales | Rajkot, India","Wholesale only. Box-wise orders. Explore aabhushansales.com"].filter(Boolean).join(" · ");
    if (platform === "pinterest") {
      const result = await api("https://api.pinterest.com/v5/pins",token,{
        board_id:boards[p.category] || boards.default,
        title:clip(name,100),description:clip(desc,500),
        link:"https://aabhushansales.com/shop.html",
        media_source:{source_type:"image_url",url:image.href}
      });
      remoteId = String(result.id || "");
    } else {
      const result = await api(base+"/media",token,{image_url:image.href,caption:clip(desc+"\n#AabhushanSales #WholesaleJewellery #ImitationJewellery",2200)});
      if (!result.id) throw new Error("Instagram container missing");
      const published = await api(base+"/media_publish",token,{creation_id:result.id});
      remoteId = String(published.id || "");
    }
    if (!remoteId) throw new Error("Publication response missing ID");
    const {error: saveError} = await db.from("social_publish_queue").update({status:"published",remote_id:remoteId,finished_at:new Date().toISOString()}).eq("id",job.id);
    if (saveError) return json({error:"Publication may have succeeded; reconcile processing job"},500);
    return json({status:"published",job:job.id});
  } catch (e) {
    // Do not automatically repeat a potentially successful external write.
    const note = e instanceof Error && /^(Social API HTTP \d+|Product or photo unavailable|Photo is not in approved public storage|Instagram container missing|Publication response missing ID)$/.test(e.message) ? e.message : "Publication outcome uncertain; reconcile before retry";
    const {error} = await db.from("social_publish_queue").update({status:"review",note,finished_at:new Date().toISOString(),...(remoteId?{remote_id:remoteId}:{})}).eq("id",job.id);
    return json({status:error?"processing":"review",job:job.id},502);
  }
});
