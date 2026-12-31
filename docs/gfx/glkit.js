// glkit：给单文件游戏内联用的 WebGL2 小工具（约 200 行，无依赖）。整段复制进游戏的 <script> 即可，按需删减。
// 提供：上下文与能力检测、着色器编译（带行号报错）、FBO、全屏通道、实例化精灵批、Canvas 贴图、
// 泛光/色调映射/颗粒/暗角后期链、动态分辨率、上下文丢失恢复。演示与效果图见 docs/gfx/README.md。
const GLKit = (() => {
  const VS_FULL = `#version 300 es
  out vec2 uv; void main(){ vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2); uv=p; gl_Position=vec4(p*2.-1.,0.,1.); }`;

  // 常用 GLSL：哈希、值噪声、fbm、worley、旋转、SDF、线性/sRGB、ACES
  const COMMON = `
  float hash12(vec2 p){ vec3 q=fract(vec3(p.xyx)*.1031); q+=dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
  vec2 hash22(vec2 p){ vec3 q=fract(vec3(p.xyx)*vec3(.1031,.1030,.0973)); q+=dot(q,q.yzx+33.33); return fract((q.xx+q.yz)*q.zy); }
  float vnoise(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*f*(f*(f*6.-15.)+10.); return mix(mix(hash12(i),hash12(i+vec2(1,0)),f.x),mix(hash12(i+vec2(0,1)),hash12(i+vec2(1,1)),f.x),f.y); }
  float fbm(vec2 p){ float a=.5,s=0.; mat2 r=mat2(.8,.6,-.6,.8); for(int i=0;i<5;i++){ s+=a*vnoise(p); p=r*p*2.03+17.1; a*=.5; } return s; }
  vec2 worley(vec2 p){ vec2 i=floor(p),f=fract(p); float a=8.,b=8.; for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){ vec2 g=vec2(x,y),o=hash22(i+g); float d=length(g+o-f); if(d<a){b=a;a=d;}else if(d<b)b=d; } return vec2(a,b); }
  mat2 rot(float a){ float c=cos(a),s=sin(a); return mat2(c,-s,s,c); }
  float sdBox(vec2 p,vec2 b,float r){ vec2 q=abs(p)-b+r; return min(max(q.x,q.y),0.)+length(max(q,0.))-r; }
  float sdSeg(vec2 p,vec2 a,vec2 b){ vec2 pa=p-a,ba=b-a; return length(pa-ba*clamp(dot(pa,ba)/dot(ba,ba),0.,1.)); }
  vec3 toLin(vec3 c){ return pow(max(c,0.),vec3(2.2)); }
  vec3 toSRGB(vec3 c){ return pow(max(c,0.),vec3(1./2.2)); }
  vec3 aces(vec3 x){ return clamp((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14),0.,1.); }
  float luma(vec3 c){ return dot(c,vec3(.2126,.7152,.0722)); }
  // 由高度函数求法线：vec3 n = normalize(vec3(-dh.x,-dh.y,1.)); 屏幕空间可直接用 dFdx/dFdy
  // GGX 高光，n/v/l 归一化，rough 0..1
  float ggx(vec3 n,vec3 v,vec3 l,float rough,float f0){ vec3 h=normalize(v+l); float a=rough*rough,a2=a*a,nh=max(dot(n,h),0.),nl=max(dot(n,l),0.),nv=max(dot(n,v),1e-3),d=nh*nh*(a2-1.)+1.; float k=(rough+1.)*(rough+1.)/8.; float g=(nl/(nl*(1.-k)+k))*(nv/(nv*(1.-k)+k)); float f=f0+(1.-f0)*pow(1.-max(dot(h,v),0.),5.); return a2/(3.14159*d*d)*g*f/(4.*nl*nv+1e-3)*nl; }
  `;

  function create(canvas, { alpha = false, depth = false, antialias = false, maxDpr = 2 } = {}) {
    const gl = canvas.getContext('webgl2', { alpha, depth, antialias, stencil: false, premultipliedAlpha: true, powerPreference: 'high-performance', preserveDrawingBuffer: false });
    if (!gl) return null; // 调用方负责降级或给出说明
    const hdr = !!gl.getExtension('EXT_color_buffer_float') || !!gl.getExtension('EXT_color_buffer_half_float');
    gl.getExtension('OES_texture_float_linear'); gl.getExtension('EXT_float_blend');
    const vao = gl.createVertexArray(); const k = { gl, hdr, lost: false, w: 0, h: 0, dpr: 1, scale: 1 };
    canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); k.lost = true; });
    canvas.addEventListener('webglcontextrestored', () => { k.lost = false; k.onrestore?.(); }); // 在 onrestore 里重建全部资源

    k.shader = (type, src) => {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) { const log = gl.getShaderInfoLog(s), n = +(/0:(\d+)/.exec(log) || [])[1]; throw new Error('着色器编译失败: ' + log + '\n' + src.split('\n').slice(Math.max(0, n - 3), n + 2).join('\n')); }
      return s;
    };
    // program(片元, 顶点?)。片元里可直接用 COMMON 里的函数；写 out vec4 o;。uniform 用 p.u.name 或 k.set(p,{...})
    k.program = (fs, vs = VS_FULL) => {
      const head = '#version 300 es\nprecision highp float;precision highp int;precision highp sampler2D;\n';
      const p = gl.createProgram(); gl.attachShader(p, k.shader(gl.VERTEX_SHADER, vs.startsWith('#version') ? vs : head + COMMON + vs));
      gl.attachShader(p, k.shader(gl.FRAGMENT_SHADER, fs.startsWith('#version') ? fs : head + COMMON + fs)); gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error('着色器链接失败: ' + gl.getProgramInfoLog(p));
      const u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) || 0; let unit = 0;
      for (let i = 0; i < n; i++) { const a = gl.getActiveUniform(p, i), name = a.name.replace('[0]', ''); u[name] = { loc: gl.getUniformLocation(p, a.name), type: a.type, size: a.size, unit: a.type === gl.SAMPLER_2D ? unit++ : -1 }; }
      return { p, u };
    };
    k.set = (prog, vals) => {
      for (const name in vals) { const u = prog.u[name], v = vals[name]; if (!u || v == null) continue;
        if (u.type === gl.SAMPLER_2D) { gl.activeTexture(gl.TEXTURE0 + u.unit); gl.bindTexture(gl.TEXTURE_2D, v.tex || v); gl.uniform1i(u.loc, u.unit); }
        else if (u.type === gl.INT || u.type === gl.BOOL) gl.uniform1i(u.loc, v);
        else if (u.type === gl.FLOAT) typeof v === 'number' ? gl.uniform1f(u.loc, v) : gl.uniform1fv(u.loc, v);
        else if (u.type === gl.FLOAT_VEC2) gl.uniform2fv(u.loc, v); else if (u.type === gl.FLOAT_VEC3) gl.uniform3fv(u.loc, v); else if (u.type === gl.FLOAT_VEC4) gl.uniform4fv(u.loc, v);
        else if (u.type === gl.FLOAT_MAT3) gl.uniformMatrix3fv(u.loc, false, v); else if (u.type === gl.FLOAT_MAT4) gl.uniformMatrix4fv(u.loc, false, v); }
    };
    // 画到目标（null = 屏幕），uniform 一次传齐
    k.pass = (prog, target, vals, { blend = false, clear = false } = {}) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fbo : null); gl.viewport(0, 0, target ? target.w : canvas.width, target ? target.h : canvas.height);
      if (clear) { gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); }
      gl.useProgram(prog.p); gl.bindVertexArray(vao); if (vals) k.set(prog, vals);
      blend ? (gl.enable(gl.BLEND), blend === 'add' ? gl.blendFunc(gl.ONE, gl.ONE) : gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)) : gl.disable(gl.BLEND);
      gl.disable(gl.DEPTH_TEST); gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    // 渲染目标。float 且设备支持时用 RGBA16F，否则自动退回 RGBA8
    k.target = (w, h, { float = true, linear = true, wrap = false, depth: d = false, mip = false } = {}) => {
      w = Math.max(1, w | 0); h = Math.max(1, h | 0); const f = float && hdr, tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, f ? gl.RGBA16F : gl.RGBA8, w, h, 0, gl.RGBA, f ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, null);
      const flt = linear ? gl.LINEAR : gl.NEAREST, wr = wrap ? gl.REPEAT : gl.CLAMP_TO_EDGE; if (mip) gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : flt); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, flt); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wr); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wr);
      const fbo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fbo); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0); let rb = null;
      if (d) { rb = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, rb); gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rb); }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); return { tex, fbo, w, h, free() { gl.deleteTexture(tex); gl.deleteFramebuffer(fbo); rb && gl.deleteRenderbuffer(rb); } };
    };
    k.mip = t => { gl.bindTexture(gl.TEXTURE_2D, t.tex); gl.generateMipmap(gl.TEXTURE_2D); }; // 画完高度图后调用一次
    k.pingpong = (w, h, o) => { let a = k.target(w, h, o), b = k.target(w, h, o); return { get read() { return a; }, get write() { return b; }, swap() { [a, b] = [b, a]; }, free() { a.free(); b.free(); } }; };
    // 用 Canvas 2D 画好的内容做贴图（字、图案、剪影）。传 tex 则更新
    k.texture = (src, { tex = gl.createTexture(), mip = true, wrap = false, premul = true } = {}) => {
      gl.bindTexture(gl.TEXTURE_2D, tex); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, premul); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); if (mip) gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      const wr = wrap ? gl.REPEAT : gl.CLAMP_TO_EDGE; gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wr); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wr);
      const ani = gl.getExtension('EXT_texture_filter_anisotropic'); if (ani && mip) gl.texParameterf(gl.TEXTURE_2D, ani.TEXTURE_MAX_ANISOTROPY_EXT, 4); return { tex, w: src.width, h: src.height };
    };
    // 实例化四边形批：attrs 如 { pos:2, size:2, rot:1, uvr:4, tint:4 }。顶点着色器里用 gl_VertexID 得到角点：
    //   vec2 q = vec2(gl_VertexID&1, gl_VertexID>>1); // 0..1
    k.batch = (prog, attrs, max = 4096) => {
      const stride = Object.values(attrs).reduce((a, b) => a + b, 0), data = new Float32Array(stride * max), buf = gl.createBuffer(), va = gl.createVertexArray(); let n = 0, off = 0;
      gl.bindVertexArray(va); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, data.byteLength, gl.DYNAMIC_DRAW);
      for (const [name, size] of Object.entries(attrs)) { const loc = gl.getAttribLocation(prog.p, name); if (loc >= 0) { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride * 4, off * 4); gl.vertexAttribDivisor(loc, 1); } off += size; }
      gl.bindVertexArray(null);
      return { get count() { return n; }, reset() { n = 0; }, push(...v) { if (n < max) { data.set(v, n * stride); n++; } },
        draw(target, vals, { blend = true, depth: dt = false } = {}) { if (!n) return; gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fbo : null); gl.viewport(0, 0, target ? target.w : canvas.width, target ? target.h : canvas.height);
          gl.useProgram(prog.p); gl.bindVertexArray(va); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, data.byteLength, gl.DYNAMIC_DRAW); gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, n * stride); if (vals) k.set(prog, vals); // 先孤立旧缓冲再写，避免阻塞
          blend ? (gl.enable(gl.BLEND), blend === 'add' ? gl.blendFunc(gl.ONE, gl.ONE) : gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)) : gl.disable(gl.BLEND); dt ? gl.enable(gl.DEPTH_TEST) : gl.disable(gl.DEPTH_TEST);
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n); gl.bindVertexArray(null); } };
    };
    // 适配尺寸，返回是否变化。scale 是动态分辨率系数
    k.resize = () => { const r = canvas.getBoundingClientRect(); k.dpr = Math.min(maxDpr, devicePixelRatio || 1) * k.scale; const w = Math.max(1, Math.round(r.width * k.dpr)), h = Math.max(1, Math.round(r.height * k.dpr)); if (w === canvas.width && h === canvas.height && k.w) return false; canvas.width = w; canvas.height = h; k.w = w; k.h = h; return true; };
    // 动态分辨率：每帧喂真实帧耗时（毫秒），持续偏慢就降一档，长期富余再升回来
    let slow = 0, fast = 0; const steps = [1, .85, .7, .55]; let step = 0;
    k.adapt = ms => { if (ms > 100) return false; if (ms > 21) { slow++; fast = 0; } else { fast++; slow = Math.max(0, slow - .5); } if (slow > 45 && step < steps.length - 1) { step++; slow = fast = 0; k.scale = steps[step]; return true; } if (fast > 900 && step > 0) { step--; fast = 0; k.scale = steps[step]; return true; } return false; };

    // 后期链：场景（线性 HDR）→ 泛光 → 调色 → 屏幕。look 里的每一项都可按游戏风格改
    k.post = () => {
      const down = k.program(`uniform sampler2D t;uniform vec2 px;uniform float th;in vec2 uv;out vec4 o;
        vec3 s(vec2 d){ vec3 c=texture(t,uv+d*px).rgb; return c; }
        void main(){ vec3 c=s(vec2(0))*4.+s(vec2(-1,-1))+s(vec2(1,-1))+s(vec2(-1,1))+s(vec2(1,1)); c/=8.; if(th>0.){ float l=max(c.r,max(c.g,c.b)); c*=smoothstep(th,th*1.8,l); } o=vec4(min(c,vec3(60.)),1.); }`);
      const up = k.program(`uniform sampler2D t;uniform vec2 px;uniform float g;in vec2 uv;out vec4 o;
        void main(){ vec3 c=texture(t,uv+vec2(-2,0)*px).rgb+texture(t,uv+vec2(2,0)*px).rgb+texture(t,uv+vec2(0,-2)*px).rgb+texture(t,uv+vec2(0,2)*px).rgb+2.*(texture(t,uv+vec2(-1,1)*px).rgb+texture(t,uv+vec2(1,1)*px).rgb+texture(t,uv+vec2(1,-1)*px).rgb+texture(t,uv+vec2(-1,-1)*px).rgb); o=vec4(c/12.*g,1.); }`);
      const fin = k.program(`uniform sampler2D t,b;uniform float bloom,exposure,grain,vignette,sat,contrast,time,ca;uniform vec3 shadowTint,lightTint;uniform vec2 res;in vec2 uv;out vec4 o;
        void main(){ vec2 d=uv-.5; vec3 c; if(ca>0.){ c=vec3(texture(t,uv+d*ca).r,texture(t,uv).g,texture(t,uv-d*ca).b); } else c=texture(t,uv).rgb;
          c+=texture(b,uv).rgb*bloom; c*=exposure; c=aces(c); c=toSRGB(c);
          float l=luma(c); c=mix(vec3(l),c,sat); c=(c-.5)*contrast+.5; c=mix(c*shadowTint,c*lightTint,smoothstep(.0,.9,l)); // 冷影暖光一类的分离色调
          c*=1.-vignette*smoothstep(.25,.95,length(d*vec2(min(res.x/res.y,1.4),1.))*1.15);
          c+=(hash12(gl_FragCoord.xy+fract(time)*917.)-.5)*grain; c+=(hash12(gl_FragCoord.yx+31.)-.5)/255.; o=vec4(c,1.); }`);
      let chain = []; const build = (w, h) => { chain.forEach(c => c.free()); chain = []; for (let i = 0, a = w / 2, b = h / 2; i < 6 && Math.min(a, b) > 6; i++, a /= 2, b /= 2) chain.push(k.target(a, b)); };
      return (scene, target, look = {}) => {
        const L = { bloom: .5, threshold: 1, exposure: 1, grain: .03, vignette: .25, sat: 1, contrast: 1, time: 0, ca: 0, shadowTint: [1, 1, 1], lightTint: [1, 1, 1], ...look };
        if (!chain.length || chain[0].w !== (scene.w / 2 | 0) || chain[0].h !== (scene.h / 2 | 0)) build(scene.w, scene.h);
        let src = scene; chain.forEach((c, i) => { k.pass(down, c, { t: src, px: [1 / src.w, 1 / src.h], th: i ? 0 : L.threshold }); src = c; });
        for (let i = chain.length - 1; i > 0; i--) k.pass(up, chain[i - 1], { t: chain[i], px: [.5 / chain[i].w, .5 / chain[i].h], g: .85 }, { blend: 'add' });
        const W = target ? target.w : canvas.width, H = target ? target.h : canvas.height;
        k.pass(fin, target || null, { t: scene, b: chain[0], ...L, bloom: L.bloom / Math.max(1, chain.length * .5), res: [W, H] });
      };
    };

    // 浮雕光照：把 2D 画面当成有厚度的实物来打光（木块、纸、沙、金箔、石壁都靠它）。
    // albedo：rgb=线性固有色；height：r=高度（像素），g=粗糙度，b=金属度，a=自发光强度。
    // height 用 k.target(w,h,{mip:true}) 建，画完后调 k.mip(height)，阴影才会柔和无台阶。
    // 点光带高度场软阴影，方向光做主光，另有天光/反光环境色和高度场环境遮蔽。金属会反射一个程序化的摄影棚环境。
    k.relief = ({ lights = 2, steps = 18, ao = 10 } = {}) => {
      const pr = k.program(`uniform sampler2D albedo,height;uniform vec2 res;uniform float time,hscale,aoR,aoK,sunSoft,envK;
        uniform vec3 Lpos[${lights}],Lcol[${lights}];uniform float Lsize[${lights}],Lrange[${lights}];uniform vec3 sunDir,sunCol,skyCol,groundCol;in vec2 uv;out vec4 o;
        float H(vec2 p){ return textureLod(height,p/res,0.).r*hscale; }
        float shade(vec2 p,float z,vec3 d,float far,float soft,float j){ float occ=0.,t=1.4+j*1.2,xy=length(d.xy); for(int i=0;i<${steps};i++){ vec3 q=vec3(p,z+.7)+d*t; float st=t*.17+1.1,w=soft*t+.8; float h=textureLod(height,q.xy/res,clamp(log2(max(st*xy,w*.8)),0.,6.)).r*hscale; occ=max(occ,(h-q.z)/w+.5*smoothstep(-w,0.,h-q.z)); t+=st*(.8+.4*j); if(t>far||occ>1.) break; } return 1.-smoothstep(.35,1.,occ); }
        vec3 env(vec3 r){ float up=r.y*.5+.5; vec3 c=mix(groundCol,skyCol,smoothstep(.1,.9,up)); float box=smoothstep(.12,.2,abs(r.x+.25))-smoothstep(.42,.5,abs(r.x+.25)); c+=skyCol*2.2*box*smoothstep(.15,.6,up); return c; }
        void main(){ vec2 p=uv*res; vec4 m=texture(height,uv); vec3 a=texture(albedo,uv).rgb; float z=m.r*hscale,j=hash12(gl_FragCoord.xy+fract(time*.37)*61.);
          vec3 n=normalize(vec3(H(p-vec2(1,0))-H(p+vec2(1,0)),H(p-vec2(0,1))-H(p+vec2(0,1)),2.)),v=vec3(0,0,1); float metal=m.b,rough=clamp(m.g,.06,1.); vec3 f0=mix(vec3(.04),a,metal),dif=a*(1.-metal);
          float occ=0.; for(int i=0;i<${ao};i++){ float g=(float(i)+j)*2.399963,r=aoR*sqrt((float(i)+.5)/float(${ao})); occ+=clamp((H(p+vec2(cos(g),sin(g))*r)-z)/(r+1.),0.,1.); } float AO=1./(1.+aoK*occ/float(${ao})*4.);
          vec3 c=dif*mix(groundCol,skyCol,n.y*.5+.5)*AO; c+=env(reflect(-v,n))*f0*envK*AO*(1.-rough*.75);
          float s=dot(sunCol,vec3(1))>0.?shade(p,z,normalize(sunDir),260.,sunSoft,j):0.; vec3 l=normalize(sunDir); c+=(dif*max(dot(n,l),0.)+ggx(n,v,l,rough,1.)*f0*3.)*sunCol*s;
          for(int i=0;i<${lights};i++){ vec3 d=Lpos[i]-vec3(p,z); float D=length(d); if(D>Lrange[i]*1.6||dot(Lcol[i],vec3(1))<=0.) continue; d/=D; float at=1./(1.+pow(D/Lrange[i]*2.2,2.)); at*=smoothstep(1.6,.8,D/Lrange[i]); float sh=shade(p,z,d,D,Lsize[i]/D,j); c+=(dif*max(dot(n,d),0.)+ggx(n,v,d,rough,1.)*f0*3.)*Lcol[i]*at*sh; }
          c+=a*m.a; o=vec4(c,1.); }`);
      const n3 = (arr, f) => { const out = new Float32Array(lights * 3); arr.slice(0, lights).forEach((x, i) => out.set(f(x), i * 3)); return out; }, n1 = (arr, f) => { const out = new Float32Array(lights); arr.slice(0, lights).forEach((x, i) => { out[i] = f(x); }); return out; };
      return (target, { albedo, height, lamps = [], sun = { dir: [-.5, .6, .6], color: [0, 0, 0], soft: .18 }, sky = [.10, .12, .16], ground = [.06, .05, .04], hscale = 1, aoR = 14, aoK = 1, env = .6, time = 0 }) =>
        k.pass(pr, target, { albedo, height, res: [target ? target.w : canvas.width, target ? target.h : canvas.height], time, hscale, aoR, aoK, envK: env, sunDir: sun.dir, sunCol: sun.color, sunSoft: sun.soft ?? .18, skyCol: sky, groundCol: ground,
          Lpos: n3(lamps, l => [l.x, l.y, l.z ?? 90]), Lcol: n3(lamps, l => l.color), Lsize: n1(lamps, l => l.size ?? 26), Lrange: n1(lamps, l => l.range ?? 500) });
    };
    return k;
  }
  return { create, COMMON, VS_FULL };
})();
