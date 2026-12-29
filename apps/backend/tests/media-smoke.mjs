// Stores, opens and deletes a photo and a video in the bucket that is set up.
import sharp from "sharp";
import {
  deleteFile, linksTo, openPublic, preparePicture, storePicture, storeVideo,
} from "../src/lib/storage";

const expect = (what, ok) => {
  if (!ok) throw new Error(`Failed: ${what}`);
  console.log(`ok  ${what}`);
};
const stored = [];
try {
  const picture = await preparePicture(
    await sharp({ create: { width: 2400, height: 1800, channels: 3, background: "#c04060" } }).jpeg().toBuffer(),
  );
  const photo = await storePicture("profile_image", picture);
  stored.push(photo.fileId);
  const opened = await openPublic(photo.url.split("/").pop());
  expect("photo comes back the same", opened.picture.equals(picture.full));

  const film = Buffer.concat([Buffer.from("\0\0\0\x18ftypmp42\0\0\0\0", "latin1"), Buffer.alloc(8_000_000, 7)]);
  const video = await storeVideo("verification_video", new Blob([film]), "video/mp4");
  stored.push(video.fileId);
  const { url } = linksTo(video);
  const part = await fetch(url, { headers: { Range: "bytes=0-99" } });
  expect("private video opens in parts with a link", part.status === 206 && (await part.arrayBuffer()).byteLength === 100);
  expect("it has the right type", part.headers.get("content-type") === "video/mp4");
  expect("it does not open without the signature", (await fetch(url.split("?")[0])).status === 403);
} finally {
  for (const fileId of stored) await deleteFile(fileId);
  console.log(`deleted ${stored.length} files`);
}
process.exit(0);
