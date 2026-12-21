/* One rounded mesh, instanced into a moving lattice and four small satellites.
   The still frame under the canvas remains usable without WebGL or scripts. */
(() => {
  const stage = document.querySelector('.sculpture');
  const canvas = stage.querySelector('canvas');
  const button = stage.querySelector('.motion');
  const search = document.querySelector('#search');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const gl = canvas.getContext('webgl2', { alpha:true, antialias:true, powerPreference:'low-power' });
  if (!gl) return;

  const vertex = `#version 300 es
    layout(location=0) in vec3 position;
    uniform float time;
    uniform vec2 tilt;
    out vec3 p, normal, localEye, world, grid;
    flat out float seed;

    mat3 turn(float yaw, float pitch, float roll) {
      vec3 c=cos(vec3(yaw,pitch,roll)), s=sin(vec3(yaw,pitch,roll));
      return mat3(c.z,s.z,0,-s.z,c.z,0,0,0,1)
           * mat3(1,0,0,0,c.y,s.y,0,-s.y,c.y)
           * mat3(c.x,0,-s.x,0,1,0,s.x,0,c.x);
    }

    void main() {
      int i=gl_InstanceID;
      seed=fract(float(i)*.618);
      vec3 center=clamp(position, vec3(-.426), vec3(.426));
      vec3 localNormal=normalize(position-center);
      p=center+.074*localNormal;
      grid=vec3(i%3,(i/3)%3,(i/9)%3)-1.;
      float cycle=time*.42;
      float breath=.5-.5*cos(time*.84);
      mat3 spin=turn(-.77+.21*sin(cycle*.8)+tilt.x, .54+.09*sin(cycle)+tilt.y, -.07+.09*sin(.64*cycle));
      float spacing=.83+.075*breath;
      vec3 offset=grid*spacing;
      // Pull individual corner pieces out along their own radial axes.
      if (i==24 || i==8 || i==6 || i==20) offset+=grid*(.082+.055*sin(time*.89+seed*6.));
      world=spin*(offset+.735*p);
      world.y+=.055*sin(time*1.16);
      if (i>=27) {
        vec3 satellite = i==27 ? vec3(-2.13,1.45,.32) : i==28 ? vec3(2.32,.87,.4)
                       : i==29 ? vec3(-2.32,-.69,.23) : vec3(1.68,-1.64,.27);
        spin=turn(time*.26+float(i), .57+.26*cos(cycle+float(i)), float(i)*.5+time*.21);
        world=spin*p*satellite.z + vec3(satellite.xy,0.);
        world.xy+=.085*vec2(cos(cycle+float(i)),sin(time*.96+float(i)));
        grid=vec3(sign(world.x),0.,0.);
      }
      normal=spin*localNormal;
      localEye=transpose(spin)*vec3(0.,0.,1.);
      gl_Position=vec4(world.x/3.5,world.y/2.7,-world.z/5.,1.);
    }
  `;
  const fragment = `#version 300 es
    precision highp float;
    in vec3 p, normal, localEye, world, grid;
    flat in float seed;
    out vec4 color;

    // Distance to the closest edge of a face, including the rounded border.
    float rim(vec3 q) {
      vec3 a=abs(q);
      return max(0.,.5-max(min(a.x,a.y),min(max(a.x,a.y),a.z)));
    }
    void main() {
      vec3 n=normalize(normal);
      vec3 r=reflect(vec3(0.,0.,-1.),n);
      float f=pow(1.-abs(n.z),3.);
      float e=rim(p);
      vec3 localNormal=normalize(p-clamp(p,vec3(-.426),vec3(.426)));
      // Trace the refracted view ray to the inside wall of this block.
      vec3 ray=refract(-normalize(localEye),localNormal,.67);
      vec3 plane=(.5-sign(ray)*p)/max(abs(ray),vec3(.0001));
      vec3 farSide=p+ray*min(plane.x,min(plane.y,plane.z));
      float inner=rim(farSide);

      float hue=smoothstep(-1.9,1.8,world.x-.5*world.y+seed*.46);
      vec3 tint=mix(vec3(.14,.52,1.),vec3(.5,.22,1.),hue);
      vec3 ice=mix(vec3(.50,.91,1.),vec3(.86,.61,1.),hue);
      float top=smoothstep(.25,.94,n.y);
      float diagonal=sin(9.*dot(p,vec3(.63,.69,.34))+seed*3.);
      float light=.24+.21*n.y-.13*n.x+.28*seed;
      vec3 body=tint*(light+.13*diagonal)+vec3(.012,.014,.071);
      body=mix(body,ice,.21*top);
      body+=tint*(.33*exp(-inner*10.)+.16*exp(-e*12.));
      body+=ice*.42*exp(-inner*96.);
      body+=ice*.15*pow(max(0.,1.-abs(diagonal+.20)),3.);
      // The core illuminates the inward edges and shines through the central blocks.
      float core=exp(-dot(world.xy,world.xy)*1.4);
      body+=core*(tint*.49+ice*.45);
      body+=tint*.27*exp(-2.1*abs(dot(p,grid)+1.));
      float strip=smoothstep(.84,.98,abs(dot(r,normalize(vec3(.1,1.,.15)))));
      float side=smoothstep(.86,.99,abs(dot(r,normalize(vec3(.9,-.3,.3)))));
      body+=ice*(.17*strip+.2*side+.85*f);
      float gloss=pow(max(dot(r,normalize(vec3(-.6,.68,.39))),0.),12.);
      body+=vec3(1.,.98,1.)*gloss*.62;
      float edge=1.-smoothstep(.0,max(.014,fwidth(e)),abs(e-.044));
      body+=ice*(edge*.60+.24*exp(-e*26.));
      body+=vec3(.46,.46,.6)*smoothstep(.72,.98,edge);
      color=vec4(body,1.);
    }
  `;
function setup() {
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.warn('Static sculpture used.', gl.getProgramInfoLog(program));
      gl.deleteProgram(program);
      return null;
    }
    gl.useProgram(program);
    const coords = [-.5, -.47, -.445, -.426, .426, .445, .47, .5];
    const vertices = [], indices = [];
    for (let axis = 0; axis < 3; axis++) {
      for (const sign of [-1, 1]) {
        for (let y = 0; y < coords.length; y++) {
          for (let x = 0; x < coords.length; x++) {
            const point = [];
            point[axis] = sign * .5;
            point[(axis + 1) % 3] = sign * coords[x];
            point[(axis + 2) % 3] = coords[y];
            const i = vertices.length / 3;
            vertices.push(...point);
            if (x && y) {
              const j = i - coords.length;
              indices.push(j-1, j, i, j-1, i, i-1);
            }
          }
        }
      }
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vertices), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(indices), gl.STATIC_DRAW);
    gl.enable(gl.CULL_FACE);
    gl.enable(gl.DEPTH_TEST);
    const time = gl.getUniformLocation(program, 'time');
    const tilt = gl.getUniformLocation(program, 'tilt');
    return () => {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.uniform1f(time, elapsed);
      gl.uniform2f(tilt, x, y);
      gl.drawElementsInstanced(gl.TRIANGLES, indices.length, gl.UNSIGNED_SHORT, 0, 31);
    };
  }

  let draw = setup();
  if (!draw) return;
  let elapsed = 0, x = 0, y = 0, aimX = 0, aimY = 0;
  let paused = reduce.matches, visible = true, last = 0, request;
  const step = 1000 / 30;
  function frame(now) {
    if (!last || now - last >= step - 1) {
      const dt = last ? Math.min(.07, (now - last) / 1000) : 0;
      last = now;
      elapsed += dt;
      x += (aimX - x) * .12;
      y += (aimY - y) * .12;
      draw();
      if (!stage.classList.contains('live')) stage.classList.add('live');
    }
    request = requestAnimationFrame(frame);
  }
  function sync() {
    cancelAnimationFrame(request);
    const play = !paused && visible && !document.hidden && !search.open && Boolean(draw);
    stage.classList.toggle('playing', play);
    button.hidden = !draw;
    button.dataset.playing = String(!paused);
    button.title = paused ? '播放动画' : '暂停动画';
    button.setAttribute('aria-label', button.title);
    last = 0;
    if (play) request = requestAnimationFrame(frame);
  }
  function resize() {
    const width = Math.min(1300, Math.round(stage.clientWidth * Math.min(2, Math.max(1.25, devicePixelRatio))));
    if (!width || canvas.width === width) return;
    canvas.width = width;
    canvas.height = Math.round(width * 54 / 70);
    if (draw && stage.classList.contains('live')) draw();
  }

  button.addEventListener('click', () => { paused = !paused; sync(); });
  stage.addEventListener('pointermove', event => {
    if (paused || event.pointerType === 'touch') return;
    const rect = stage.getBoundingClientRect();
    aimX = ((event.clientX - rect.left) / rect.width - .5) * .74;
    aimY = ((event.clientY - rect.top) / rect.height - .5) * .52;
  });
  stage.addEventListener('pointerleave', () => { aimX = aimY = 0; });
  reduce.addEventListener('change', () => { paused = reduce.matches; sync(); });
  document.addEventListener('visibilitychange', sync);
  new MutationObserver(sync).observe(search, { attributes:true, attributeFilter:['open'] });
  canvas.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    draw = null;
    stage.classList.remove('live');
    sync();
  });
  canvas.addEventListener('webglcontextrestored', () => { draw = setup(); sync(); });
  new ResizeObserver(resize).observe(stage);
  new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; sync(); }).observe(stage);
  resize();
  sync();
})();
