# glkit 用法速查

`glkit.js` 整段内联到游戏里。坐标原点在左下（GL 习惯），长度单位是画布像素；颜色在线性空间算，最后由后期链转到 sRGB。

```js
const k = GLKit.create(canvas); if (!k) { /* 显示说明 */ }
const prog = k.program(`uniform sampler2D t; uniform vec2 res; in vec2 uv; out vec4 o; void main(){ o = texture(t, uv); }`);
let A, H, S;
function size(){ if (!k.resize() && A) return; [A,H,S].forEach(t => t && t.free());
  A = k.target(k.w, k.h); H = k.target(k.w, k.h, { mip: true }); S = k.target(k.w, k.h); }
const lit = k.relief({ lights: 2, steps: 30, ao: 14 }), post = k.post();
// 每帧
size(); k.pass(albedoProg, A, {...}); k.pass(heightProg, H, {...}); k.mip(H);
lit(S, { albedo: A, height: H, lamps: [{ x, y, z: 235, size: 60, range: 1050, color: [6.4,4.2,2.2] }], sky: [...], ground: [...] });
post(S, null, { bloom: .4, exposure: 1.05, grain: .035, vignette: .4, shadowTint: [.95,.98,1.08], lightTint: [1.03,1,.95], time });
if (k.adapt(frameMs)) { /* 分辨率档位变了，下一帧 size() 会重建目标 */ }
```

- `k.batch(prog, { pos:2, size:2, rot:1, uvr:4, tint:4 })`：实例化四边形，一次画几千个。`push(...)`、`draw(target, uniforms, { blend })`。
- `k.texture(canvas2d)`：把 Canvas 2D 画的字、图案、剪影变成贴图；先 `ctx.filter='blur(2px)'` 再当高度图，就有倒角。
- 片元里直接可用：`hash12 hash22 vnoise fbm worley rot sdBox sdSeg toLin toSRGB aces luma ggx`。
- 手动时钟测试时画面照常推进；无头 Chrome 支持 WebGL2。

实测：四个样板同时以 1440×900 运行，每个约 51–56 帧；单独运行满 60 帧。
