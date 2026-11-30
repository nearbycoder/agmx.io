import { env } from "../env"

export const contentDisposition = (filename: string, inline: boolean) => {
  const clean = filename.replace(/[\r\n\0]+/g, " ").trim() || "attachment"
  const fallback = clean.replace(/["\\]/g, "_").replace(/[^\x20-\x7e]/g, "_")
  const encoded = encodeURIComponent(clean).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
  return `${inline ? "inline" : "attachment"}; filename="${fallback}"; filename*=UTF-8''${encoded}`
}

type S3 = { client: import("@aws-sdk/client-s3").S3Client; signer: import("@aws-sdk/client-s3").S3Client; bucket: string; sdk: typeof import("@aws-sdk/client-s3"); presigner: typeof import("@aws-sdk/s3-request-presigner") }
let s3p: Promise<S3> | null = null
const getS3 = (): Promise<S3> => {
  if (env.storage.driver !== "s3") throw new Error("Database storage has no object keys")
  return (s3p ??= (async () => {
    const { bucket, endpoint, publicEndpoint, forcePathStyle, region, accessKeyId, secretAccessKey } = env.storage
    if (!bucket) throw new Error("ATTACHMENT_STORAGE=s3 requires STORAGE_BUCKET")
    const [sdk, presigner] = await Promise.all([import("@aws-sdk/client-s3"), import("@aws-sdk/s3-request-presigner")])
    const mk = (ep?: string) => new sdk.S3Client({ region: endpoint ? (forcePathStyle ? region : "auto") : region, endpoint: ep, forcePathStyle, credentials: accessKeyId && secretAccessKey ? { accessKeyId, secretAccessKey } : undefined })
    const client = mk(endpoint)
    return { client, signer: publicEndpoint ? mk(publicEndpoint) : client, bucket, sdk, presigner }
  })())
}
const retry = async <A>(f: () => Promise<A>) => { for (let i = 0; ; i++) try { return await f() } catch (e) { if (i >= 2) throw e } }

export const storage = {
  driver: env.storage.driver,
  async put(Key: string, Body: Buffer, ContentType: string) {
    if (env.storage.driver !== "s3") return null
    const { client, bucket: Bucket, sdk } = await getS3()
    await retry(() => client.send(new sdk.PutObjectCommand({ Bucket, Key, Body, ContentType })))
    return Key
  },
  async get(Key: string) {
    const { client, bucket: Bucket, sdk } = await getS3()
    return retry(async () => Buffer.from(await (await client.send(new sdk.GetObjectCommand({ Bucket, Key }))).Body!.transformToByteArray()))
  },
  async remove(keys: ReadonlyArray<string>) {
    if (env.storage.driver !== "s3" || !keys.length) return
    const { client, bucket: Bucket, sdk } = await getS3()
    for (let i = 0; i < keys.length; i += 1000) await retry(() => client.send(new sdk.DeleteObjectsCommand({ Bucket, Delete: { Objects: keys.slice(i, i + 1000).map((Key) => ({ Key })), Quiet: true } })))
  },
  async signedUrl(Key: string, o: { filename: string; contentType: string; inline: boolean }) {
    const { signer, bucket: Bucket, sdk, presigner } = await getS3()
    return retry(() => presigner.getSignedUrl(signer, new sdk.GetObjectCommand({ Bucket, Key, ResponseContentType: o.contentType, ResponseContentDisposition: contentDisposition(o.filename, o.inline), ResponseCacheControl: "private, max-age=300" }), { expiresIn: 300 }))
  }
}
