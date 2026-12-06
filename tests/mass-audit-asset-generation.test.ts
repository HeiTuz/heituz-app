import assert from "node:assert/strict";
import { test } from "node:test";
import { withJobTrackingUi, type JobTrackingUiFixture, type UiRequest } from "./_jobTrackingUiFixture.ts";

function admission(f: JobTrackingUiFixture, path: string) {
  const received = f.defer<UiRequest>();
  f.route("POST", path, (request) => {
    received.resolve(request);
    return Response.json({ requestId: Object(request.body).requestId }, { status: 202 });
  });
  return received.promise;
}

function complete(f: JobTrackingUiFixture, request: UiRequest) {
  const requestId = Object(request.body).requestId;
  f.openStream();
  f.emit("done", { requestId, image: "data:image/png;base64,AA==", url: "/generated/fixture.mp4",
    filename: "fixture.png", provider: Object(request.body).provider, elapsed: 1 });
}

test("CRE-01: Grok 영상에서 GPT로 전환하면 이미지 공급자로 요청한다", () => withJobTrackingUi(async (f) => {
  const store = f.runtime.useAppStore;
  store.setState({ assetGenPrompt: "synthetic", imageModel: "gpt-6.1-sol" });
  store.getState().setAssetGenProvider("grok");
  store.getState().setAssetGenKind("video");
  store.getState().setAssetGenProvider("grok-api");
  assert.equal(store.getState().assetGenKind, "video", "Grok 간 전환은 영상 유지");
  store.getState().setAssetGenProvider("oauth");
  const received = admission(f, "/api/generate");
  f.route("POST", "/api/assets", () => Response.json({ asset: { id: "a" } }));
  const work = f.track(store.getState().generateAssetGen());
  const request = await received;
  complete(f, request);
  await work;
  assert.equal(store.getState().assetGenKind, "image");
  assert.deepEqual(f.requests.filter(r => new URL(r.url).pathname === "/api/generate")
    .map(r => ({ kind: "image", provider: Object(r.body).provider })), [{ kind: "image", provider: "oauth" }]);
  assert.equal(f.requests.filter(r => new URL(r.url).pathname === "/api/video/generate").length, 0);
}));

test("CRE-02: 이미지·영상 최초 저장과 재시도는 시작 프로젝트와 미분류를 보존한다", async () => {
  for (const kind of ["image", "video"] as const) for (const project of ["project-A", null]) {
    await withJobTrackingUi(async (f) => {
      const store = f.runtime.useAppStore, saves: Array<{ folderId?: string; kind: string }> = [];
      f.route("GET", "/api/assets", () => Response.json({ assets: [], nextCursor: null }));
      f.route("GET", "/api/assets/folders", () => Response.json({ folders: [] }));
      f.route("GET", "/api/assets/tags", () => Response.json({ tags: [] }));
      store.setState({ assetGenPrompt: "synthetic", imageModel: "gpt-6.1-sol" });
      store.getState().setAssetGenProvider("grok");
      store.getState().setAssetGenKind(kind);
      store.getState().setSelectedProject(project);
      let failSave = true;
      f.route("POST", "/api/assets", ({ body }) => {
        saves.push({ folderId: Object(body).folderId, kind: Object(body).kind });
        return failSave ? Response.json({ error: "synthetic registration failure" }, { status: 500 })
          : Response.json({ asset: { id: "a" } });
      });
      const received = admission(f, kind === "video" ? "/api/video/generate" : "/api/generate");
      const work = f.track(store.getState().generateAssetGen());
      const request = await received;
      store.getState().setSelectedProject("project-B");
      complete(f, request);
      await work;
      const item = store.getState().assetGenItems[0];
      assert.ok(item?.requestId);
      assert.deepEqual(store.getState().assetGenSaveFailures, [item.requestId]);
      failSave = false;
      await store.getState().retryAssetGenSave(item.requestId);
      assert.deepEqual(saves, [{ folderId: project ?? undefined, kind }, { folderId: project ?? undefined, kind }]);
      assert.deepEqual(store.getState().assetGenSaveFailures, []);
      assert.equal(store.getState().selectedProjectId, "project-B");
      delete item.assetGenProjectId;
      await store.getState().retryAssetGenSave(item.requestId);
      assert.equal(saves[2]?.folderId, "project-B", "이전 결과는 현재 프로젝트를 사용");
    });
  }
});
