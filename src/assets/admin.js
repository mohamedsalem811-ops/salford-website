/* Salford admin — products, photos/videos (upload or link), orders, settings. */
(function () {
  'use strict';
  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  var tt;
  function toast(m, bad) { var el = $('.toast'); el.textContent = m; el.className = 'toast' + (bad ? ' bad' : ''); el.hidden = false; clearTimeout(tt); tt = setTimeout(function () { el.hidden = true; }, 3500); }
  function api(method, url, body, raw) {
    var opt = { method: method, headers: {}, credentials: 'same-origin' };
    if (raw) opt.body = raw; else if (body !== undefined) { opt.headers['content-type'] = 'application/json'; opt.body = JSON.stringify(body); }
    return fetch('/admin/api' + url, opt).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) { if (!r.ok) { var e = new Error(d.error || ('Error ' + r.status)); e.status = r.status; throw e; } return d; });
    });
  }
  function retry(fn, n) { return fn().catch(function (e) { if (n > 1 && (!e.status || e.status >= 500)) return new Promise(function (res) { setTimeout(res, 1500); }).then(function () { return retry(fn, n - 1); }); throw e; }); }
  function formJSON(form) {
    var o = {};
    $$('input, select, textarea', form).forEach(function (el) { if (!el.name) return; o[el.name] = el.type === 'checkbox' ? el.checked : el.value; });
    return o;
  }
  var busy = 0;
  window.addEventListener('beforeunload', function (e) { if (busy > 0) { e.preventDefault(); e.returnValue = ''; } });

  /* ---------- product list ---------- */
  document.addEventListener('click', function (e) {
    var tg = e.target.closest('[data-toggle]');
    if (tg) {
      var p = tg.getAttribute('data-toggle').split(':');
      api('POST', '/products/' + p[0] + '/toggle', { field: p[1] }).then(function (d) {
        tg.classList.toggle('on', !!d.value); tg.setAttribute('aria-checked', d.value ? 'true' : 'false'); toast('Saved');
      }).catch(function (err) { toast(err.message, true); });
    }
    var rs = e.target.closest('[data-restore]');
    if (rs) api('POST', '/products/' + rs.getAttribute('data-restore') + '/restore').then(function () { toast('Restored'); setTimeout(function () { location.reload(); }, 600); });
    var del = e.target.closest('[data-delete]');
    if (del && confirm('Delete this product? You can restore it from Products → Deleted.')) {
      api('DELETE', '/products/' + del.getAttribute('data-delete')).then(function () { location.href = '/admin'; });
    }
    var rma = e.target.closest('[data-remove-admin]');
    if (rma && confirm('Remove this team member?')) api('DELETE', '/admins/' + rma.getAttribute('data-remove-admin')).then(function () { location.reload(); }).catch(function (err) { toast(err.message, true); });
  });

  /* ---------- bulk link check / safe copies ---------- */
  $$('[data-batch]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var op = btn.getAttribute('data-batch'), status = $('[data-batch-status]'), ok = 0, bad = [], after = 0;
      $$('[data-batch]').forEach(function (b) { b.disabled = true; }); status.hidden = false; busy++;
      (function step() {
        retry(function () { return op === 'translate' ? api('POST', '/products/translate-missing', { after: after }) : api('POST', '/media/batch', { op: op, after: after }); }, 3).then(function (d) {
          d.report.forEach(function (r) { if (r.ok) ok++; else bad.push(r); });
          status.textContent = (op === 'check' ? 'Checked ' : op === 'translate' ? 'Translated ' : 'Copied ') + ok + ' · problems ' + bad.length + ' · remaining ' + d.remaining;
          if (d.next && d.remaining > 0) { after = d.next; step(); return; }
          busy--; $$('[data-batch]').forEach(function (b) { b.disabled = false; });
          status.innerHTML = esc(status.textContent) + ' · done' + (bad.length ? '<br>' + bad.slice(0, 30).map(function (r) { return '<a href="/admin/p/' + r.product_id + '">Product ' + r.product_id + '</a>: ' + esc(r.reason || 'failed'); }).join('<br>') : '');
        }).catch(function (err) { busy--; status.textContent = 'Stopped: ' + err.message + '. Press the button again to continue.'; $$('[data-batch]').forEach(function (b) { b.disabled = false; }); });
      })();
    });
  });

  /* ---------- photo processing (on this device, never on the server) ---------- */
  var MAX_PHOTO = 25 * 1024 * 1024, MAX_VIDEO = 100 * 1024 * 1024, SIZES = [400, 900, 1800];
  var seen = {};
  function hex(n) { var a = new Uint8Array(n); crypto.getRandomValues(a); return Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join(''); }
  function fingerprint(file) { return file.slice(0, 4 * 1024 * 1024).arrayBuffer().then(function (b) { return crypto.subtle.digest('SHA-256', b); }).then(function (h) { return Array.prototype.map.call(new Uint8Array(h), function (x) { return ('0' + x.toString(16)).slice(-2); }).join('') + ':' + file.size; }); }
  function decode(file) {
    if (window.createImageBitmap) {
      return createImageBitmap(file, { imageOrientation: 'from-image' }).catch(function () { return viaImg(file); });
    }
    return viaImg(file);
  }
  function viaImg(file) {
    return new Promise(function (res, rej) {
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () { res(img); setTimeout(function () { URL.revokeObjectURL(url); }, 1000); };
      img.onerror = function () { URL.revokeObjectURL(url); rej(new Error(/heic|heif/i.test(file.type + file.name) ? 'This iPhone photo format (HEIC) can’t be read in this browser. Upload from the iPhone itself, or set Camera → Formats → Most Compatible.' : 'This file could not be read as a photo.')); };
      img.src = url;
    });
  }
  function toBlob(canvas, type, q) { return new Promise(function (res) { canvas.toBlob(res, type, q); }); }
  function encode(canvas) {
    return toBlob(canvas, 'image/webp', 0.82).then(function (b) { return b && b.type === 'image/webp' ? b : toBlob(canvas, 'image/jpeg', 0.85); });
  }
  /** Turns any photo into up to 3 sizes, upright, without hidden data (location etc.). */
  function processPhoto(file, widths) {
    if (file.size > MAX_PHOTO) return Promise.reject(new Error('Larger than 25 MB. Export a smaller version and try again.'));
    return decode(file).then(function (src) {
      var W = src.width, H = src.height;
      if (W * H > 50e6) throw new Error('More than 50 megapixels. Export a smaller version and try again.');
      if (Math.max(W, H) < 800) throw new Error('Too small (' + W + ' × ' + H + '). Use a photo at least 1200 px wide.');
      var warn = Math.max(W, H) < 1200 ? 'Small photo (' + W + ' × ' + H + '): it may look soft when zoomed.' : '';
      var ws = (widths || SIZES).map(function (w) { return Math.min(w, W); }).filter(function (w, i, a) { return a.indexOf(w) === i; });
      var out = [], chain = Promise.resolve();
      ws.forEach(function (w) {
        chain = chain.then(function () {
          var h = Math.round(H * w / W), c = document.createElement('canvas'); c.width = w; c.height = h;
          var ctx = c.getContext('2d'); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high'; ctx.drawImage(src, 0, 0, w, h);
          return encode(c).then(function (b) { out.push({ w: w, blob: b }); c.width = c.height = 0; });
        });
      });
      return chain.then(function () { if (src.close) src.close(); return { variants: out, width: W, height: H, warn: warn }; });
    });
  }
  function uploadPhoto(file, productId, onStatus) {
    return processPhoto(file).then(function (r) {
      var base = hex(9), total = r.variants.reduce(function (s, v) { return s + v.blob.size; }, 0), done = 0;
      onStatus('Uploading · ' + (file.size / 1048576).toFixed(1) + ' MB → ' + Math.round(total / 1024) + ' KB', 0);
      var chain = Promise.resolve();
      r.variants.forEach(function (v) {
        chain = chain.then(function () {
          return retry(function () { return api('PUT', '/upload?product=' + productId + '&base=' + base + '&w=' + v.w, undefined, v.blob); }, 3)
            .then(function () { done += v.blob.size; onStatus(null, Math.round(done / total * 100)); });
        });
      });
      return chain.then(function () {
        return api('POST', '/media', { product_id: productId, kind: 'image', r2_key: 'u/' + productId + '/' + base, sizes: r.variants.map(function (v) { return v.w; }), width: r.width, height: r.height, bytes: total });
      }).then(function (d) { d.note = (file.size / 1048576).toFixed(1) + ' MB → ' + Math.round(total / 1024) + ' KB · 3 sizes · location data removed' + (r.warn ? ' · ' + r.warn : ''); return d; });
    });
  }
  function looksHevc(file) {
    var head = file.slice(0, 256 * 1024), tail = file.slice(Math.max(0, file.size - 1024 * 1024));
    return Promise.all([head.arrayBuffer(), tail.arrayBuffer()]).then(function (bs) {
      var dec = new TextDecoder('latin1'), s = bs.map(function (b) { return dec.decode(b); }).join('');
      return /hvc1|hev1/.test(s) && !/avc1/.test(s);
    }).catch(function () { return false; });
  }
  function uploadVideo(file, productId, onStatus) {
    if (file.size > MAX_VIDEO) return Promise.reject(new Error('Videos can be up to 100 MB. Trim or export a smaller version.'));
    return looksHevc(file).then(function (hevc) {
      if (hevc && !confirm('This video uses the HEVC format, which many Android phones can’t play. For best results set the iPhone camera to “Most Compatible” and record again. Upload anyway?')) throw new Error('Upload cancelled.');
      return api('POST', '/video/start', { product_id: productId, type: file.type, size: file.size });
    }).then(function (s) {
      var PART = 10 * 1024 * 1024, n = Math.ceil(file.size / PART), parts = [], chain = Promise.resolve();
      for (var i = 0; i < n; i++) (function (i) {
        chain = chain.then(function () {
          onStatus('Uploading video · part ' + (i + 1) + ' of ' + n, Math.round(i / n * 100));
          return retry(function () { return api('PUT', '/video/part?key=' + encodeURIComponent(s.key) + '&uploadId=' + encodeURIComponent(s.uploadId) + '&n=' + (i + 1), undefined, file.slice(i * PART, (i + 1) * PART)); }, 3)
            .then(function (p) { parts.push(p); });
        });
      })(i);
      return chain.then(function () { return api('POST', '/video/complete', { key: s.key, uploadId: s.uploadId, parts: parts, product_id: productId, size: file.size }); });
    });
  }

  /* ---------- product edit: details ---------- */
  var pform = $('[data-product-form]');
  if (pform) {
    var pid = Number(pform.getAttribute('data-product-form'));
    var dirty = false;
    pform.addEventListener('input', function () { dirty = true; });
    window.addEventListener('beforeunload', function (e) { if (dirty) { e.preventDefault(); e.returnValue = ''; } });
    pform.addEventListener('submit', function (e) {
      e.preventDefault();
      toast('Saving…');
      api('PUT', '/products/' + pid, formJSON(pform)).then(function (d) {
        dirty = false; fillAr(d);
        toast(d.translated === false ? 'Saved. The Arabic text could not be written right now: press “Translate again” later.' : d.translated ? 'Saved, Arabic text written' : 'Saved', d.translated === false);
      }).catch(function (err) { toast(err.message, true); });
    });
    var fillAr = function (d) {
      if (d.short_ar != null) pform.elements.short_ar.value = d.short_ar;
      if (d.desc_ar != null) pform.elements.desc_ar.value = d.desc_ar;
    };
    var tb = $('[data-translate]');
    if (tb) tb.addEventListener('click', function () {
      if (dirty) { toast('Save your changes first, then translate.', true); return; }
      if ((pform.elements.short_ar.value || pform.elements.desc_ar.value) && !confirm('Replace the Arabic short line and description with a new translation?')) return;
      tb.disabled = true; toast('Translating…');
      api('POST', '/products/' + pid + '/translate').then(function (d) { fillAr(d); toast('Arabic text written'); })
        .catch(function (err) { toast(err.message, true); }).then(function () { tb.disabled = false; });
    });
  }

  /* ---------- product edit: media manager ---------- */
  var mm = $('[data-media-manager]');
  if (mm) {
    var mpid = Number(mm.getAttribute('data-media-manager'));
    var list = $('[data-media-list]', mm);
    var items = JSON.parse($('[data-media-json]', mm).textContent || '[]');
    var draw = function () {
      $('[data-media-count]', mm).textContent = '· ' + items.filter(function (m) { return m.kind !== 'video'; }).length + ' of 8 photos, ' + items.filter(function (m) { return m.kind === 'video'; }).length + ' video';
      list.innerHTML = items.map(function (m, i) {
        var thumb = m.kind === 'image' ? '<img src="' + esc(m.preview) + '" alt="" loading="lazy">' : '<span class="vid">' + (m.kind === 'youtube' ? 'YouTube' : 'Video') + '</span>';
        var src = m.source === 'upload' ? 'Uploaded' : 'Link · ' + esc((m.url || '').replace(/^https?:\/\//, '').slice(0, 48)) + (m.r2_key ? ' · safe copy kept' : '');
        var tag = m.status === 'broken' ? '<span class="tag bad">Broken</span>' : i === 0 && m.kind === 'image' ? '<span class="tag main">Main</span>' : '<span class="tag ok">' + (m.source === 'upload' ? 'Ready' : 'Link') + '</span>';
        return '<li class="mitem" draggable="true" data-id="' + m.id + '"><span class="th">' + thumb + '</span><span class="mi"><b>' + src + '</b>' + (m.note ? '<small>' + esc(m.note) + '</small>' : '') +
          (m.bytes ? '<small>' + (m.bytes / 1048576).toFixed(2) + ' MB</small>' : '') + '</span>' + tag +
          '<span class="mbtns"><button type="button" class="a-btn sm" data-up="' + i + '" aria-label="Move up">↑</button><button type="button" class="a-btn sm" data-down="' + i + '" aria-label="Move down">↓</button><button type="button" class="a-btn sm danger" data-rm="' + m.id + '">Remove</button></span></li>';
      }).join('') + pending.map(function (p) { return '<li class="mitem pending"><span class="th"></span><span class="mi"><b>' + esc(p.name) + '</b><small>' + esc(p.status) + '</small>' + (p.pct != null ? '<span class="prog"><b style="width:' + p.pct + '%"></b></span>' : '') + '</span><span class="tag ' + (p.error ? 'bad' : 'run') + '">' + (p.error ? 'Not added' : 'Working') + '</span></li>'; }).join('');
    };
    var pending = [];
    var saveOrder = function () { api('PUT', '/media/order', { product_id: mpid, ids: items.map(function (m) { return m.id; }) }).then(function () { toast('Order saved'); }).catch(function (err) { toast(err.message, true); }); };
    draw();

    list.addEventListener('click', function (e) {
      var up = e.target.closest('[data-up]'), down = e.target.closest('[data-down]'), rm = e.target.closest('[data-rm]');
      if (up || down) {
        var i = Number((up || down).getAttribute(up ? 'data-up' : 'data-down')), j = up ? i - 1 : i + 1;
        if (j < 0 || j >= items.length) return;
        var t = items[i]; items[i] = items[j]; items[j] = t; draw(); saveOrder();
      }
      if (rm && confirm('Remove this photo or video?')) {
        api('DELETE', '/media/' + rm.getAttribute('data-rm')).then(function () { items = items.filter(function (m) { return String(m.id) !== rm.getAttribute('data-rm'); }); draw(); toast('Removed'); }).catch(function (err) { toast(err.message, true); });
      }
    });
    var dragId = null;
    list.addEventListener('dragstart', function (e) { var li = e.target.closest('.mitem'); if (li) dragId = li.getAttribute('data-id'); });
    list.addEventListener('dragover', function (e) { e.preventDefault(); });
    list.addEventListener('drop', function (e) {
      e.preventDefault(); var li = e.target.closest('.mitem'); if (!li || !dragId) return;
      var from = items.findIndex(function (m) { return String(m.id) === dragId; }), to = items.findIndex(function (m) { return String(m.id) === li.getAttribute('data-id'); });
      if (from < 0 || to < 0 || from === to) return;
      var m = items.splice(from, 1)[0]; items.splice(to, 0, m); dragId = null; draw(); saveOrder();
    });

    var handleFiles = function (files) {
      var arr = Array.prototype.slice.call(files);
      var photosLeft = 8 - items.filter(function (m) { return m.kind !== 'video'; }).length;
      var chain = Promise.resolve();
      arr.forEach(function (file) {
        var isVideo = /^video\//.test(file.type), job = { name: file.name, status: 'Waiting…', pct: null };
        pending.push(job);
        if (!isVideo && photosLeft-- <= 0) { job.status = 'A product can have up to 8 photos.'; job.error = true; return; }
        chain = chain.then(function () {
          busy++; job.status = isVideo ? 'Checking video…' : 'Preparing photo…'; draw();
          return fingerprint(file).then(function (fp) {
            if (seen[fp]) throw new Error('Same photo already added — skipped.');
            seen[fp] = true;
            var on = function (msg, pct) { if (msg) job.status = msg; if (pct != null) job.pct = pct; draw(); };
            return isVideo ? uploadVideo(file, mpid, on) : uploadPhoto(file, mpid, on);
          }).then(function (d) {
            d.media.preview = d.media.r2_key ? (d.media.sizes && d.media.sizes !== '[]' ? '/m/' + d.media.r2_key + '-' + JSON.parse(d.media.sizes)[0] : '/m/' + d.media.r2_key) : d.media.url;
            d.media.note = d.note; items.push(d.media); pending.splice(pending.indexOf(job), 1); draw();
          }).catch(function (err) { job.status = err.message; job.error = true; job.pct = null; draw(); })
            .then(function () { busy--; });
        });
      });
      draw();
      chain.then(function () { setTimeout(function () { pending = pending.filter(function (p) { return !p.error; }); }, 15000); });
    };
    $('[data-media-file]', mm).addEventListener('change', function (e) { handleFiles(e.target.files); e.target.value = ''; });
    var drop = $('[data-drop]', mm);
    ['dragenter', 'dragover'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add('over'); }); });
    ['dragleave', 'drop'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove('over'); }); });
    drop.addEventListener('drop', function (e) { if (e.dataTransfer && e.dataTransfer.files.length) handleFiles(e.dataTransfer.files); });

    $('[data-link-add]', mm).addEventListener('click', function () {
      var input = $('[data-link-input]', mm), url = input.value.trim(), btn = this;
      if (!url) return input.focus();
      btn.disabled = true; btn.textContent = 'Checking…'; busy++;
      api('POST', '/media/link', { product_id: mpid, url: url, copy: $('[data-link-copy]', mm).checked }).then(function (d) {
        d.media.preview = d.media.kind === 'image' ? (d.media.r2_key ? '/m/' + d.media.r2_key : d.media.url) : '';
        d.media.note = d.copy ? (d.copy.ok ? 'Safe copy kept' : 'Link added, but the safe copy failed: ' + d.copy.reason) : '';
        items.push(d.media); draw(); input.value = ''; toast('Link added');
      }).catch(function (err) { toast(err.message, true); })
        .then(function () { busy--; btn.disabled = false; btn.textContent = 'Add link'; });
    });
  }

  /* ---------- quick import by file name: BRAND-CODE(PRICE).jpg ---------- */
  var qi = $('[data-quick-import]');
  if (qi) qi.addEventListener('change', function () {
    var files = Array.prototype.slice.call(qi.files), status = $('[data-batch-status]'), ok = 0, bad = [];
    status.hidden = false; busy++;
    var groups = {};
    files.forEach(function (f) {
      var m = f.name.match(/^(SWAROVSKI|TIFFANY|APM|PANDORA)[-_ ]+([0-9A-Za-z+]+)\s*\(\s*([\d.]+)/i);
      if (!m) { bad.push(f.name + ': name must look like SWAROVSKI-5642976(550).jpg'); return; }
      var key = m[1].toUpperCase() + '|' + m[2];
      (groups[key] = groups[key] || { brand: m[1].toLowerCase(), code: m[2], price: Number(m[3]), files: [] }).files.push(f);
    });
    var chain = Promise.resolve();
    Object.keys(groups).forEach(function (k) {
      var g = groups[k];
      chain = chain.then(function () {
        status.textContent = 'Creating ' + g.code + '… (' + ok + ' done)';
        return api('POST', '/products/quick', { brand: g.brand, code: g.code, price: g.price }).then(function (d) {
          var c2 = Promise.resolve();
          g.files.slice(0, 8).forEach(function (f) { c2 = c2.then(function () { return uploadPhoto(f, d.id, function () {}); }); });
          return c2.then(function () { ok++; });
        }).catch(function (err) { bad.push(g.code + ': ' + err.message); });
      });
    });
    chain.then(function () {
      busy--; qi.value = '';
      status.innerHTML = esc(ok + ' draft products created. Add their names, then set them Live.') + (bad.length ? '<br>' + bad.map(esc).join('<br>') : '');
      setTimeout(function () { location.href = '/admin?show=hidden'; }, bad.length ? 6000 : 1500);
    });
  });

  /* ---------- orders ---------- */
  var of = $('[data-order-form]');
  // a new status is added to the history and changes which "Send update" button is highlighted, so the page reloads
  if (of) of.addEventListener('submit', function (e) { e.preventDefault(); api('POST', '/orders/' + of.getAttribute('data-order-form'), formJSON(of)).then(function (r) { toast('Saved'); if (r && r.changed) setTimeout(function () { location.reload(); }, 600); }).catch(function (err) { toast(err.message, true); }); });

  /* ---------- customers: loyalty switch ---------- */
  var lf = $('[data-loyalty-form]');
  if (lf) lf.addEventListener('submit', function (e) { e.preventDefault(); api('POST', '/loyalty', formJSON(lf)).then(function () { toast('Loyalty saved'); setTimeout(function () { location.reload(); }, 600); }).catch(function (err) { toast(err.message, true); }); });

  /* ---------- settings ---------- */
  var sf = $('[data-settings-form]');
  if (sf) {
    sf.addEventListener('submit', function (e) { e.preventDefault(); api('POST', '/settings', formJSON(sf)).then(function () { toast('Settings saved'); }).catch(function (err) { toast(err.message, true); }); });
    $$('[data-banner-upload]', sf).forEach(function (inp) {
      inp.addEventListener('change', function () {
        var f = inp.files[0]; if (!f) return;
        var field = sf.elements[inp.getAttribute('data-banner-upload')], wide = /_image$/.test(field.name);
        toast('Uploading banner…'); busy++;
        processPhoto(f, [wide ? 2400 : 1080]).then(function (r) {
          var v = r.variants[0], base = hex(9);
          return api('PUT', '/upload?product=banner&base=' + base + '&w=' + v.w, undefined, v.blob);
        }).then(function (d) { field.value = d.url; toast('Banner uploaded. Press Save settings.'); })
          .catch(function (err) { toast(err.message, true); }).then(function () { busy--; inp.value = ''; });
      });
    });
  }
  var aa = $('[data-add-admin]');
  if (aa) aa.addEventListener('submit', function (e) { e.preventDefault(); api('POST', '/admins', formJSON(aa)).then(function () { location.reload(); }).catch(function (err) { toast(err.message, true); }); });
  var cp = $('[data-change-password]');
  if (cp) cp.addEventListener('submit', function (e) { e.preventDefault(); api('POST', '/password', formJSON(cp)).then(function () { cp.reset(); toast('Password changed. Other devices are signed out.'); }).catch(function (err) { toast(err.message, true); }); });
  var es = $('[data-end-sessions]');
  if (es) es.addEventListener('click', function () { if (confirm('Sign out on every other phone and computer?')) api('POST', '/sessions/end-others').then(function () { toast('Other devices are signed out'); }).catch(function (err) { toast(err.message, true); }); });

  /* ---------- Release 1: offers, codes, delivery ---------- */
  function formErr(form, msg) { var el = $('[data-form-err]', form); if (el) { el.textContent = msg || ''; el.hidden = !msg; } if (msg) toast(msg, true); }
  function saving(form, on) { $$('button[type="submit"]', form).concat(form.id ? $$('button[form="' + form.id + '"]') : []).forEach(function (b) { b.disabled = on; }); }
  document.addEventListener('click', function (e) {
    var cp = e.target.closest('[data-copy]');
    if (cp) { var v = cp.getAttribute('data-copy'); (navigator.clipboard ? navigator.clipboard.writeText(v) : Promise.reject()).then(function () { toast('Link copied'); }, function () { toast('Select the link and copy it'); }); }
  });

  var off = $('[data-offer-form]');
  if (off) {
    var oid = Number(off.getAttribute('data-offer-form'));
    var LD = {}; try { LD = JSON.parse($('#look-defaults').textContent); } catch (err) { LD = {}; }
    var MAP = { banner: 'ttl', sub: 'sub', kicker: 'kick', caption: 'strip' };
    var lookNow = function () { var r = $('input[name="template"]:checked', off); return r ? r.value : 'ind'; };
    var kindNow = function () { var r = $('input[name="kind"]:checked', off); return r ? r.value : 'percent'; };
    var topTier = function () { var m = 0; for (var i = 0; i < 4; i++) { var v = Number(off.elements['tier_pct_' + i].value); if (v > m) m = v; } return m; };
    var showKind = function () {
      var k = kindNow();
      $$('[data-kind]', off).forEach(function (el) { el.hidden = el.getAttribute('data-kind') !== k; });
    };
    var showDefaults = function () {
      var d = LD[lookNow()]; if (!d) return;
      var k = kindNow();
      var pct = (k === 'tiers' ? topTier() : off.elements.percent.value) || d.pct;
      $$('[data-def]', off).forEach(function (inp) {
        var f = inp.getAttribute('data-def'), l = inp.getAttribute('data-lang');
        var def = String(d[l][MAP[f]] || '');
        if (k === 'none' && (f === 'badge' || def.indexOf('{pct}') >= 0)) { inp.placeholder = f === 'banner' ? '(write your own title)' : '(empty)'; return; }
        if (k === 'tiers' && f !== 'badge') def = def.replace(/\{pct\}%/g, l === 'ar' ? 'حتى {pct}%' : 'up to {pct}%');
        inp.placeholder = f === 'badge' ? '−' + pct + '%' : def.replace(/\{pct\}/g, pct).replace(/\{year\}/g, new Date().getFullYear() + (lookNow() === 'ny' && new Date().getMonth() === 11 ? 1 : 0));
      });
      off.elements.name_en.placeholder = d.en.name; off.elements.name_ar.placeholder = d.ar.name;
      $('[data-photo-field]', off).hidden = !d.photo;
    };
    $$('input[name="template"]', off).forEach(function (r) { r.addEventListener('change', function () { var d = LD[r.value]; if (d && !oid) off.elements.percent.value = d.pct; showDefaults(); }); });
    off.elements.percent.addEventListener('input', showDefaults);
    $$('input[name="kind"], input[name^="tier_pct_"]', off).forEach(function (r) { r.addEventListener('input', function () { showKind(); showDefaults(); }); r.addEventListener('change', function () { showKind(); showDefaults(); }); });
    showKind();
    $$('input[name="scope_mode"]', off).forEach(function (r) { r.addEventListener('change', function () { $('[data-scope-some]', off).hidden = $('input[name="scope_mode"]:checked', off).value === 'all'; }); });
    showDefaults();
    off.addEventListener('submit', function (e) {
      e.preventDefault(); formErr(off, '');
      var b = formJSON(off);
      b.template = lookNow();
      b.kind = kindNow();
      b.scope_mode = ($('input[name="scope_mode"]:checked', off) || {}).value || 'all';
      b.brands = $$('input[name="sc_brand"]:checked', off).map(function (x) { return x.value; });
      b.cats = $$('input[name="sc_cat"]:checked', off).map(function (x) { return x.value; });
      saving(off, true);
      api(oid ? 'PUT' : 'POST', '/offers' + (oid ? '/' + oid : ''), b).then(function (d) {
        saving(off, false);
        if (d.warning) alert(d.warning);
        toast('Saved');
        if (!oid) location.href = '/admin/offers/' + d.id;
      }).catch(function (err) { saving(off, false); formErr(off, err.message); });
    });
    var odel = $('[data-offer-delete]');
    if (odel) odel.addEventListener('click', function () {
      if (confirm('Delete this offer? Past orders keep their prices.')) api('DELETE', '/offers/' + oid).then(function () { location.href = '/admin/offers'; }).catch(function (err) { toast(err.message, true); });
    });
  }

  /* ---------- Release 4: reminders, early access, calendar, Instagram images ---------- */
  document.addEventListener('click', function (e) {
    // the link opens WhatsApp as usual; the person is marked as sent at the same time
    var es = e.target.closest('[data-early-sent]');
    if (es) { var ep = es.getAttribute('data-early-sent').split(':'); api('POST', '/offers/' + ep[0] + '/early-sent', { phone: ep[1] }).then(function () { es.classList.toggle('p', false); es.textContent = 'Send again'; }).catch(function (err) { toast(err.message, true); }); }
    var rs = e.target.closest('[data-rm-sent]');
    if (rs) api('POST', '/reminders/' + rs.getAttribute('data-rm-sent') + '/sent').then(function () { rs.classList.toggle('p', false); rs.textContent = 'Send again'; }).catch(function (err) { toast(err.message, true); });
    var rd = e.target.closest('[data-rm-del]');
    if (rd && confirm('Remove this person from the list?')) api('DELETE', '/reminders/' + rd.getAttribute('data-rm-del')).then(function () { var tr = rd.closest('tr'); if (tr) tr.hidden = true; toast('Removed'); }).catch(function (err) { toast(err.message, true); });
    var od = e.target.closest('[data-occ-del]');
    if (od && confirm('Delete this occasion from the calendar?')) api('DELETE', '/occasions/' + od.getAttribute('data-occ-del')).then(function () { var f = od.closest('form'); if (f) f.hidden = true; toast('Deleted'); }).catch(function (err) { toast(err.message, true); });
  });
  $$('[data-occ]').forEach(function (f) {
    var id = Number(f.getAttribute('data-occ'));
    f.addEventListener('submit', function (e) {
      e.preventDefault(); saving(f, true);
      api(id ? 'PUT' : 'POST', '/occasions' + (id ? '/' + id : ''), formJSON(f)).then(function () { saving(f, false); toast('Saved'); setTimeout(function () { location.reload(); }, 500); })
        .catch(function (err) { saving(f, false); toast(err.message, true); });
    });
  });

  var im = $('[data-offer-image]');
  if (im) {
    var D = {}; try { D = JSON.parse($('#img-data').textContent); } catch (err) { D = { ar: {}, en: {}, photos: [], g: ['#ffffff', '#ffffff'] }; }
    var cv = $('canvas', im), ctx = cv.getContext('2d'), blob = null;
    var pics = D.photos.map(function (u) { return new Promise(function (ok) { var i = new Image(); i.onload = function () { ok(i); }; i.onerror = function () { ok(null); }; i.src = u; }); });
    var FONT = 'Alexandria, "IBM Plex Sans Arabic", system-ui, sans-serif';
    var val = function (n) { var r = $('input[name="' + n + '"]:checked', im); return r ? r.value : ''; };
    var wrap = function (text, max) {
      var words = String(text || '').split(/\s+/), lines = [], line = '';
      words.forEach(function (w) { var t = line ? line + ' ' + w : w; if (ctx.measureText(t).width > max && line) { lines.push(line); line = w; } else line = t; });
      if (line) lines.push(line);
      return lines;
    };
    var say = function (text, y, size, weight, color, max, gap) {
      if (!text) return y;
      ctx.font = weight + ' ' + size + 'px ' + FONT; ctx.fillStyle = color;
      wrap(text, max).forEach(function (l) { ctx.fillText(l, cv.width / 2, y + size); y += size * (gap || 1.3); });
      return y + size * 0.35;
    };
    var cover = function (img, x, y, w, h, r) {
      ctx.save(); ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x, y, w, h, r); else ctx.rect(x, y, w, h);
      ctx.clip();
      var s = Math.max(w / img.width, h / img.height), iw = img.width * s, ih = img.height * s;
      ctx.drawImage(img, x + (w - iw) / 2, y + (h - ih) / 2, iw, ih); ctx.restore();
    };
    var draw = function (imgs) {
      var story = val('img_fmt') !== 'post', L = val('img_lang') === 'en' ? 'en' : 'ar', W = D[L] || {};
      var withPics = $('input[name="img_photos"]', im).checked;
      imgs = withPics ? imgs.filter(Boolean) : [];
      cv.width = 1080; cv.height = story ? 1920 : 1080;
      var w = cv.width, h = cv.height;
      var g = D.radial ? ctx.createRadialGradient(w / 2, 0, 50, w / 2, 0, h * 1.1) : ctx.createLinearGradient(0, 0, w * 0.35, h);
      g.addColorStop(0, D.g[0]); g.addColorStop(1, D.g[D.g.length - 1]);
      ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
      ctx.direction = L === 'ar' ? 'rtl' : 'ltr'; ctx.textAlign = 'center';
      ctx.strokeStyle = D.acc; ctx.globalAlpha = 0.5; ctx.lineWidth = 3; ctx.strokeRect(36, 36, w - 72, h - 72); ctx.globalAlpha = 1;
      var y = story ? 170 : 90, max = w - 200;
      y = say('SALFORD', y, story ? 40 : 30, '700', D.acc, max);
      y += story ? 30 : 6;
      y = say(W.kick, y, story ? 46 : 34, '500', D.acc, max);
      y = say(W.ttl, y, story ? 104 : (imgs.length ? 70 : 86), '700', D.ttl, max, 1.2);
      y = say(W.sub, y, story ? 54 : 40, '500', D.ink, max);
      (W.extras || []).forEach(function (x) { y = say(x, y, story ? 40 : 30, '500', D.ink, max); });
      var foot = story ? 300 : 150;
      if (imgs.length) {
        var top = y + 30, bottom = h - foot - 20, ph = bottom - top;
        if (ph > 160) {
          if (imgs.length === 1 || !story) {
            var n = story ? 1 : Math.min(3, imgs.length), gap = 24, pw = (w - 160 - gap * (n - 1)) / n, sz = Math.min(pw, ph);
            var x0 = (w - (sz * n + gap * (n - 1))) / 2;
            for (var i = 0; i < n; i++) cover(imgs[i], x0 + i * (sz + gap), top + (ph - sz) / 2, sz, sz, 28);
          } else {
            var big = Math.min(w - 220, ph * 0.66), sm = Math.min((w - 220 - 24) / 2, ph - big - 24);
            cover(imgs[0], (w - big) / 2, top, big, big, 32);
            var rest = imgs.slice(1, 3), xs = (w - (sm * rest.length + 24 * (rest.length - 1))) / 2;
            rest.forEach(function (img, k) { cover(img, xs + k * (sm + 24), top + big + 24, sm, sm, 24); });
          }
        }
      }
      if (W.badge) {
        var r = story ? 110 : 80, bx = L === 'ar' ? 150 : w - 150, by = story ? 520 : 250;
        if (!imgs.length) by = h - foot - r - 40;
        ctx.beginPath(); ctx.arc(bx, by, r, 0, Math.PI * 2); ctx.fillStyle = D.sbg; ctx.fill();
        ctx.font = '700 ' + (story ? 62 : 46) + 'px ' + FONT; ctx.fillStyle = D.sink; ctx.textBaseline = 'middle'; ctx.fillText(W.badge, bx, by); ctx.textBaseline = 'alphabetic';
      }
      var fy = h - foot + (story ? 30 : 0);
      fy = say(W.dates, fy, story ? 44 : 32, '500', D.ink, max);
      var bw = story ? 560 : 440, bh = story ? 100 : 76, bx2 = (w - bw) / 2;
      ctx.fillStyle = D.bbg; ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(bx2, fy, bw, bh, bh / 2); else ctx.rect(bx2, fy, bw, bh); ctx.fill();
      ctx.font = '700 ' + (story ? 42 : 32) + 'px ' + FONT; ctx.fillStyle = D.bink; ctx.textBaseline = 'middle'; ctx.fillText('salfordlibya.com', w / 2, fy + bh / 2); ctx.textBaseline = 'alphabetic';
      blob = null;
      cv.toBlob(function (b) { blob = b; }, 'image/png');
    };
    var redraw = function () { Promise.all(pics).then(draw); };
    $$('input', im).forEach(function (x) { x.addEventListener('change', redraw); });
    var fileName = function () { return 'salford-' + D.name + '-' + (val('img_fmt') || 'story') + '-' + (val('img_lang') || 'ar') + '.png'; };
    var download = function () {
      if (!blob) { toast('One moment…'); return; }
      var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = fileName(); document.body.appendChild(a); a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.parentNode.removeChild(a); }, 1500);
    };
    $('[data-img-dl]', im).addEventListener('click', download);
    $('[data-img-share]', im).addEventListener('click', function () {
      if (!blob) { toast('One moment…'); return; }
      var f = new File([blob], fileName(), { type: 'image/png' });
      if (navigator.canShare && navigator.canShare({ files: [f] })) navigator.share({ files: [f] }).catch(function () {});
      else download();
    });
    var fontsReady = document.fonts && document.fonts.load ? Promise.all([document.fonts.load('700 80px Alexandria', 'سالفورد'), document.fonts.load('500 40px Alexandria', 'Salford')]).catch(function () {}) : Promise.resolve();
    fontsReady.then(redraw);
  }

  var cf = $('[data-code-form]');
  if (cf) {
    var cid = Number(cf.getAttribute('data-code-form'));
    cf.elements.code.addEventListener('input', function () { cf.elements.code.value = cf.elements.code.value.toUpperCase().replace(/\s+/g, ''); });
    cf.addEventListener('submit', function (e) {
      e.preventDefault(); formErr(cf, ''); saving(cf, true);
      api(cid ? 'PUT' : 'POST', '/codes' + (cid ? '/' + cid : ''), formJSON(cf)).then(function (d) {
        saving(cf, false); toast('Saved');
        if (!cid) location.href = '/admin/codes/' + d.id; else setTimeout(function () { location.reload(); }, 500);
      }).catch(function (err) { saving(cf, false); formErr(cf, err.message); });
    });
    var cdel = $('[data-code-delete]');
    if (cdel) cdel.addEventListener('click', function () {
      if (confirm('Delete this code?')) api('DELETE', '/codes/' + cid).then(function () { location.href = '/admin/codes'; }).catch(function (err) { toast(err.message, true); });
    });
  }

  var df = $('[data-delivery-form]');
  if (df) {
    var dirty = false;
    df.addEventListener('input', function () { dirty = true; });
    window.addEventListener('beforeunload', function (e) { if (dirty) { e.preventDefault(); e.returnValue = ''; } });
    var guard = function () { return !dirty || confirm('You have changes that are not saved. Continue and lose them?'); };
    var after = function () { dirty = false; location.reload(); };
    df.addEventListener('submit', function (e) {
      e.preventDefault(); formErr(df, ''); saving(df, true);
      api('PUT', '/delivery', formJSON(df)).then(function () { saving(df, false); dirty = false; toast('Saved'); setTimeout(function () { location.reload(); }, 600); })
        .catch(function (err) { saving(df, false); formErr(df, err.message); });
    });
    df.addEventListener('click', function (e) {
      var ap = e.target.closest('[data-apply-city]');
      if (ap) {
        var sec = ap.closest('.d-city'), pr = $('[data-all-price]', sec).value, ta = $('[data-all-time-ar]', sec).value, te = $('[data-all-time-en]', sec).value;
        if (pr === '' && !ta && !te) { toast('Type a price or a time first', true); return; }
        $$('tr[data-area-id]', sec).forEach(function (tr) {
          if (pr !== '') $('[data-price]', tr).value = pr;
          if (ta) $('[data-time-ar]', tr).value = ta;
          if (te) $('[data-time-en]', tr).value = te;
        });
        dirty = true; toast('Filled in. Press “Save delivery”.');
      }
      var aa = e.target.closest('[data-add-area]');
      if (aa) {
        var row = aa.closest('.a-row'), nar = $('[data-new-area-ar]', row).value.trim(), nen = $('[data-new-area-en]', row).value.trim();
        if (!nar) { toast('Type the area name in Arabic', true); return; }
        if (guard()) api('POST', '/delivery/areas', { city_id: Number(aa.getAttribute('data-add-area')), name_ar: nar, name_en: nen }).then(after).catch(function (err) { toast(err.message, true); });
      }
      if (e.target.closest('[data-add-city]')) {
        var r2 = e.target.closest('.a-row'), car = $('[data-new-city-ar]', r2).value.trim(), cen = $('[data-new-city-en]', r2).value.trim();
        if (!car) { toast('Type the city name in Arabic', true); return; }
        if (guard()) api('POST', '/delivery/cities', { name_ar: car, name_en: cen }).then(after).catch(function (err) { toast(err.message, true); });
      }
      var da = e.target.closest('[data-del-area]');
      if (da && guard() && confirm('Delete this area?')) api('DELETE', '/delivery/areas/' + da.getAttribute('data-del-area')).then(after).catch(function (err) { toast(err.message, true); });
      var dc = e.target.closest('[data-del-city]');
      if (dc && guard() && confirm('Delete this city and all its areas?')) api('DELETE', '/delivery/cities/' + dc.getAttribute('data-del-city')).then(after).catch(function (err) { toast(err.message, true); });
    });
  }

  /* ---------- Release 3: waiting list, reviews, trust page ---------- */
  $$('[data-r3-switch]').forEach(function (f) {
    f.addEventListener('submit', function (e) {
      e.preventDefault();
      api('POST', '/r3-switch', { key: f.getAttribute('data-r3-switch'), on: f.elements.on.checked }).then(function (d) { toast(d.on ? 'Switched on' : 'Switched off'); setTimeout(function () { location.reload(); }, 600); }).catch(function (err) { toast(err.message, true); });
    });
  });
  document.addEventListener('click', function (e) {
    // the link opens WhatsApp as usual; the person is marked as sent at the same time
    var ws = e.target.closest('[data-wl-sent]');
    if (ws) api('POST', '/waitlist/' + ws.getAttribute('data-wl-sent') + '/sent').then(function () { ws.classList.remove('p'); ws.textContent = 'Send again'; }).catch(function (err) { toast(err.message, true); });
    var wd = e.target.closest('[data-wl-del]');
    if (wd && confirm('Remove this person from the waiting list?')) api('DELETE', '/waitlist/' + wd.getAttribute('data-wl-del')).then(function () { var tr = wd.closest('tr'); if (tr) tr.hidden = true; toast('Removed'); }).catch(function (err) { toast(err.message, true); });
    var rv = e.target.closest('[data-rv]');
    if (rv) {
      var p = rv.getAttribute('data-rv').split(':'), del = p[1] === 'delete';
      var rvCard = rv.closest('[data-review]'), many = Number(rv.getAttribute('data-rv-n')) > 1, live = !!rvCard && !$('[data-rv$=":approve"]', rvCard);
      if (del && !confirm('Delete this review for good? Its photos are deleted too.')) return;
      if (p[1] === 'approve_nophoto' && !confirm((many ? 'All the photos of this review will be deleted for good' : 'The photo will be deleted for good') + (live ? '. The review stays on the site.' : ', and the review approved.') + ' Continue?')) return;
      rv.disabled = true;
      (del ? api('DELETE', '/reviews/' + p[0]) : api('POST', '/reviews/' + p[0], { action: p[1] })).then(function () {
        if (rvCard && p[1] === 'approve_nophoto' && live) {
          // an approved review keeps its place; only its photos go
          $$('[data-rv-photos], [data-rv-photos] + .a-muted', rvCard).forEach(function (x) { x.parentNode.removeChild(x); });
          rv.parentNode.removeChild(rv); toast(many ? 'Photos deleted' : 'Photo deleted'); return;
        }
        if (rvCard) rvCard.hidden = true;
        toast({ approve: 'Approved: it is on the site', approve_nophoto: many ? 'Approved without the photos' : 'Approved without the photo', reject: 'Hidden from the site', 'delete': 'Deleted' }[p[1]] || 'Saved');
      }).catch(function (err) { rv.disabled = false; toast(err.message, true); });
    }
  });
  var tf = $('[data-trust-form]');
  if (tf) {
    var gal = $('[data-gallery]', tf), gadd = $('[data-gal-add]', tf);
    var galItem = function (url) {
      var li = document.createElement('li'); li.setAttribute('data-url', url);
      li.innerHTML = '<img alt="" src="' + esc(url) + '"><label class="a-f">Caption (Arabic)<input name="cap_ar" dir="rtl" maxlength="120"></label><label class="a-f">Caption (English)<input name="cap_en" maxlength="120"></label><button class="a-btn" type="button" data-gal-del>Remove</button>';
      gal.appendChild(li);
    };
    tf.addEventListener('click', function (e) { var d = e.target.closest('[data-gal-del]'); if (d) { var li = d.closest('li'); li.parentNode.removeChild(li); } });
    gadd.addEventListener('change', function () {
      var files = Array.prototype.slice.call(gadd.files || []), room = Math.max(24 - $$('li', gal).length, 0), chain = Promise.resolve();
      if (files.length > room) { toast('Up to 24 photos: ' + room + ' more can be added', true); files = files.slice(0, room); }
      busy++;
      files.forEach(function (f, i) {
        chain = chain.then(function () {
          toast('Uploading photo ' + (i + 1) + ' of ' + files.length + '…');
          return processPhoto(f, [1080]).then(function (r) { return retry(function () { return api('PUT', '/upload?product=banner&base=' + hex(9) + '&w=' + r.variants[0].w, undefined, r.variants[0].blob); }, 3); }).then(function (d) { galItem(d.url); });
        }).catch(function (err) { toast(err.message, true); });
      });
      chain.then(function () { busy--; gadd.value = ''; if (files.length) toast('Uploaded. Press Save trust page.'); });
    });
    tf.addEventListener('submit', function (e) {
      e.preventDefault(); saving(tf, true);
      var g = $$('li', gal).map(function (li) { return { url: li.getAttribute('data-url'), cap_ar: $('[name="cap_ar"]', li).value, cap_en: $('[name="cap_en"]', li).value }; });
      api('POST', '/trust', { trust_text_ar: tf.elements.trust_text_ar.value, trust_text_en: tf.elements.trust_text_en.value, gallery: g })
        .then(function (d) { formErr(tf, ''); toast('Trust page saved · ' + d.photos + ' photo' + (d.photos === 1 ? '' : 's')); })
        .catch(function (err) { formErr(tf, err.message); }).then(function () { saving(tf, false); });
    });
  }
  /* ---------- Release 5: Ready to ask, menu count, review photos, mini product preview ---------- */
  var TODO = 'salford.rvTodo';
  function todoStale() { try { sessionStorage.removeItem(TODO); } catch (x) { /* private mode */ } }
  /** The "Reviews · N" menu count (cached for a minute; `fresh` asks the server again, e.g. right after Ask or Skip). */
  function navCount(fresh) {
    var link = $('[data-rv-count]');
    if (!link) return;
    var put = function (d) {
      var n = Number(d && d.total) || 0;
      link.textContent = 'Reviews' + (n ? ' · ' + n : '');
      link.title = n ? [d.ask ? d.ask + ' to ask' : '', d.approve ? d.approve + ' to approve' : ''].filter(Boolean).join(', ') : '';
    };
    var c = null;
    try { c = JSON.parse(sessionStorage.getItem(TODO) || 'null'); } catch (x) { c = null; }
    if (!fresh && c && Date.now() - c.t < 60000 && !/^\/admin\/reviews/.test(location.pathname)) { put(c.d); return; }
    api('GET', '/reviews/todo').then(function (d) { put(d); try { sessionStorage.setItem(TODO, JSON.stringify({ t: Date.now(), d: d })); } catch (x) { /* ignore */ } }).catch(function () { /* the menu still works */ });
  }
  navCount(false);
  /** A toast with one button (Undo). */
  function toastDo(m, label, fn) {
    var el = $('.toast'); el.className = 'toast'; el.textContent = m + ' ';
    var b = document.createElement('button'); b.type = 'button'; b.className = 'toast-do'; b.textContent = label;
    b.addEventListener('click', function () { el.hidden = true; fn(); });
    el.appendChild(b); el.hidden = false; clearTimeout(tt); tt = setTimeout(function () { el.hidden = true; }, 7000);
  }
  var shortDay = function () { try { return new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Africa/Tripoli' }); } catch (x) { return 'today'; } };
  function askCount(panel, by) {
    var tag = panel && $('h2 .tag', panel);
    if (!tag) return;
    var n = Math.max(0, (parseInt(tag.getAttribute('data-n') || tag.textContent, 10) || 0) + by);
    tag.setAttribute('data-n', String(n));
    tag.className = 'tag ' + (n ? 'warn' : 'ok'); tag.textContent = n ? n + ' to send' : 'All done';
  }
  function askPost(id, what) { todoStale(); return api('POST', '/orders/' + id + '/review-ask', { do: what }).then(function (r) { navCount(true); return r; }); }
  document.addEventListener('click', function (e) {
    var a = e.target.closest('[data-ask]');
    if (!a) return;
    var p = a.getAttribute('data-ask').split(':'), id = p[0], what = p[1], row = a.closest('[data-ask-row]'), panel = a.closest('[data-ask-panel]');
    if (a.tagName !== 'A') e.preventDefault(); // a link still opens WhatsApp; it is marked at the same time
    if (a.getAttribute('aria-busy') === 'true') return;
    a.setAttribute('aria-busy', 'true');
    var counted = row && (a.classList.contains('p') || what === 'remind') && !row.closest('details');
    askPost(id, what).then(function () {
      if (what === 'skip') {
        if (row) row.hidden = true;
        if (counted || (row && !row.closest('details') && $('a.p[data-ask]', row))) askCount(panel, -1);
        toastDo('Skipped: this order won’t be suggested again.', 'Undo', function () {
          askPost(id, 'unskip').then(function () { if (row) { row.hidden = false; if (!row.closest('details') && $('a.p[data-ask]', row)) askCount(panel, 1); } toast('Back in the list'); }).catch(function (err) { toast(err.message, true); });
        });
        return;
      }
      if (row) {
        a.removeAttribute('aria-busy'); // so the buttons brought back by Undo work again
        var box = $('.ask-do', row), before = box.innerHTML;
        box.innerHTML = '<span class="tag ok">' + (what === 'remind' ? 'Reminder sent ✓' : 'Asked ✓') + '</span> <button type="button" class="a-btn ghost sm" data-ask-undo>Undo</button>';
        row.classList.add('done');
        if (counted) askCount(panel, -1);
        $('[data-ask-undo]', box).addEventListener('click', function () {
          askPost(id, what === 'remind' ? 'unremind' : 'unask').then(function () { box.innerHTML = before; row.classList.remove('done'); if (counted) askCount(panel, 1); toast('Undone'); }).catch(function (err) { toast(err.message, true); });
        });
      } else {
        var st = $('[data-ask-state]');
        if (st) st.innerHTML = '<span class="tag">' + (what === 'remind' ? 'Reminder sent ' : 'Asked ') + esc(shortDay()) + '</span>';
        if (what === 'remind') a.hidden = true;
        else { a.classList.remove('p'); a.textContent = 'Ask again'; }
        toast(what === 'remind' ? 'Marked: reminder sent' : 'Marked as asked');
      }
    }).catch(function (err) { toast(err.message, true); }).then(function () { a.removeAttribute('aria-busy'); });
  });

  /* hide one photo of a review (it stays private and can be shown again) */
  var approveLabel = function (shown, total) { return !total ? 'Approve' : !shown ? 'Approve (no photos on show)' : shown === 1 ? (total === 1 ? 'Approve with photo' : 'Approve with 1 photo') : 'Approve with ' + shown + ' photos'; };
  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-rv-ph]');
    if (!b || b.disabled) return;
    var p = b.getAttribute('data-rv-ph').split(':'), hide = b.getAttribute('aria-pressed') !== 'true', li = b.closest('li');
    b.disabled = true;
    api('POST', '/reviews/' + p[0], { action: 'photo', n: Number(p[1]), hidden: hide }).then(function (d) {
      li.classList.toggle('off', hide);
      b.setAttribute('aria-pressed', hide ? 'true' : 'false'); b.textContent = hide ? 'Show it' : 'Hide this photo';
      var tag = $('.rv-ph-tag', li); if (tag) tag.textContent = hide ? 'Hidden' : 'Photo ' + (Number(p[1]) + 1);
      var card = b.closest('[data-review]'), ap = card && $('[data-rv$=":approve"]', card);
      if (ap) ap.textContent = approveLabel(d.shown, d.total);
      toast(hide ? 'Photo hidden: only the team can see it' : 'Photo will show on the site');
    }).catch(function (err) { toast(err.message, true); }).then(function () { b.disabled = false; });
  }, true);
  // keep the menu count fresh after approving, rejecting or deleting a review
  document.addEventListener('click', function (e) { if (e.target.closest('[data-rv]')) todoStale(); }, true);

  /* ---------- the mini product preview (a sheet; the page stays where it is) ---------- */
  var pv = null, pvOpener = null, pvSeq = 0;
  var lyd = function (dirham) { var v = Number(dirham) / 1000; return v.toLocaleString('en-US', { maximumFractionDigits: v % 1 === 0 ? 0 : 3 }) + ' LYD'; };
  var STATE = { in_stock: ['ok', 'In stock'], sold_out: ['warn', 'Sold out'], hidden: ['', 'Hidden from the shop'], deleted: ['bad', 'Removed from the shop'] };
  function pvSheet() {
    if (pv) return pv;
    pv = document.createElement('dialog');
    pv.className = 'pv'; pv.setAttribute('aria-labelledby', 'pv-title');
    pv.innerHTML = '<div class="pv-in"><span class="pv-grab" aria-hidden="true"></span><button type="button" class="pv-x" aria-label="Close" data-pv-close>×</button><div class="pv-body"></div></div>';
    pv.addEventListener('click', function (e) {
      if (e.target === pv || e.target.closest('[data-pv-close]')) { pv.close(); return; }
      var cp = e.target.closest('[data-pv-copy]');
      if (cp) {
        var url = location.origin + cp.getAttribute('data-pv-copy');
        (navigator.clipboard ? navigator.clipboard.writeText(url) : Promise.reject()).then(function () { cp.textContent = 'Copied ✓'; setTimeout(function () { cp.textContent = 'Copy link'; }, 1600); }, function () { window.prompt('Copy the link:', url); });
      }
      var dot = e.target.closest('[data-pv-dot]');
      if (dot) { var tr = $('.pv-tr', pv); tr.scrollTo({ left: Number(dot.getAttribute('data-pv-dot')) * tr.clientWidth, behavior: 'smooth' }); }
    });
    pv.addEventListener('close', function () { document.documentElement.classList.remove('pv-open'); if (pvOpener && pvOpener.focus) pvOpener.focus({ preventScroll: true }); });
    // swipe the sheet down to close it (on the handle, the photos' top area or the text, not while scrolling the text)
    var y0 = null, dy = 0, inner = $('.pv-in', pv);
    pv.addEventListener('touchstart', function (e) { var body = $('.pv-body', pv); y0 = e.touches.length === 1 && (!body.contains(e.target) || body.scrollTop <= 0) ? e.touches[0].clientY : null; dy = 0; }, { passive: true });
    pv.addEventListener('touchmove', function (e) { if (y0 === null) return; dy = e.touches[0].clientY - y0; if (dy > 8) { inner.style.transition = 'none'; inner.style.transform = 'translateY(' + dy + 'px)'; } }, { passive: true });
    pv.addEventListener('touchend', function () { if (y0 === null) return; y0 = null; inner.style.transition = ''; inner.style.transform = ''; if (dy > 90) pv.close(); dy = 0; });
    document.body.appendChild(pv);
    return pv;
  }
  function pvRender(btn, d) {
    var g = function (k) { return btn.getAttribute('data-pv-' + k) || ''; };
    var gone = !d || d.state === 'deleted';
    var photos = d && d.photos && d.photos.length ? d.photos : (g('img') ? [{ s: g('img') }] : []);
    var st = STATE[d ? d.state : 'deleted'];
    var paid = g('paid'), h = '';
    h += '<div class="pv-ph">' + (photos.length ? '<div class="pv-tr" dir="ltr">' + photos.map(function (ph, i) { return '<img src="' + esc(ph.s) + '" alt="' + (i ? '' : esc((d && d.name) || g('name'))) + '"' + (i > 1 ? ' loading="lazy"' : '') + (ph.w && ph.h ? ' width="' + ph.w + '" height="' + ph.h + '"' : '') + '>'; }).join('') + '</div>' : '<div class="pv-none">No photo</div>') +
      (photos.length > 1 ? '<p class="pv-dots" dir="ltr">' + photos.map(function (_, i) { return '<button type="button" data-pv-dot="' + i + '" aria-label="Photo ' + (i + 1) + '"' + (i ? '' : ' aria-current="true"') + '></button>'; }).join('') + '</p>' : '') + '</div>';
    h += '<div class="pv-txt">';
    h += '<p class="pv-br">' + esc((d && d.brand) || g('brand')) + '</p><h2 id="pv-title" dir="auto">' + esc((d && d.name) || g('name')) + '</h2>';
    if (d && d.name_ar) h += '<p class="pv-ar" dir="rtl">' + esc(d.name_ar) + '</p>';
    h += '<p class="pv-code"><code>' + esc((d && d.code) || g('code')) + '</code><span class="tag ' + st[0] + '">' + st[1] + '</span></p>';
    if (gone) h += '<p class="pv-gone">' + (d && d.deleted_at ? 'Removed on ' + esc(d.deleted_at) + '. ' : 'This piece is no longer in the shop. ') + 'What the customer bought is shown from the order.' + '</p>';
    h += '<dl class="pv-pr">';
    if (g('gift')) h += '<div><dt>They paid</dt><dd><span class="tag ret">Free gift</span></dd></div>';
    else if (paid) h += '<div><dt>They paid</dt><dd>' + lyd(paid) + '</dd></div>';
    if (d && !gone) {
      h += '<div><dt>Today</dt><dd>' + esc(d.today_txt) + ' LYD' + (d.pct ? ' <span class="tag ok">−' + d.pct + '% offer</span>' : '') + (d.today !== d.price ? '<br><s class="a-muted">' + esc(d.price_txt) + ' LYD</s>' : '') + '</dd></div>';
      if (paid && !g('gift')) { var diff = d.today - Number(paid); if (diff) h += '<div><dt>Change</dt><dd class="a-muted">' + (diff > 0 ? '+' : '−') + lyd(Math.abs(diff)) + (diff > 0 ? ' more now' : ' less now') + '</dd></div>'; }
    }
    h += '</dl>';
    if (d) h += '<p class="pv-facts">' + [d.sold + ' sold', d.waiting ? d.waiting + ' waiting for it' : '', d.reviews ? '★ ' + d.rating + ' · ' + d.reviews + ' review' + (d.reviews === 1 ? '' : 's') : 'No reviews yet'].filter(Boolean).map(esc).join(' · ') + '</p>';
    h += '<div class="pv-do">';
    if (d && d.state !== 'deleted') {
      if (d.state === 'in_stock' || d.state === 'sold_out') h += '<a class="a-btn p" href="' + esc(d.shop) + '" target="_blank" rel="noopener">Open in shop ↗</a>';
      h += '<a class="a-btn" href="' + esc(d.edit) + '">Edit product</a>';
      if (d.state !== 'hidden') h += '<button type="button" class="a-btn" data-pv-copy="' + esc(d.shop) + '">Copy link</button>';
    } else if (d) h += '<a class="a-btn" href="/admin?show=deleted">Deleted products</a>';
    h += '</div></div>';
    $('.pv-body', pv).innerHTML = h;
    var tr = $('.pv-tr', pv), dots = $$('[data-pv-dot]', pv);
    if (tr && dots.length) tr.addEventListener('scroll', function () { var i = Math.round(tr.scrollLeft / Math.max(tr.clientWidth, 1)); dots.forEach(function (x, j) { if (j === i) x.setAttribute('aria-current', 'true'); else x.removeAttribute('aria-current'); }); }, { passive: true });
  }
  document.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-pv]');
    if (!btn) return;
    e.preventDefault();
    var sheet = pvSheet(), seq = ++pvSeq;
    pvOpener = btn;
    $('.pv-body', sheet).innerHTML = '<p class="a-muted pv-wait">Loading…</p>';
    if (!sheet.open) { if (sheet.showModal) sheet.showModal(); else sheet.setAttribute('open', ''); }
    document.documentElement.classList.add('pv-open');
    api('GET', '/products/' + btn.getAttribute('data-pv') + '/peek').then(function (d) { if (seq === pvSeq) pvRender(btn, d); }, function (err) {
      if (seq !== pvSeq) return;
      if (err.status === 404) pvRender(btn, null);
      else $('.pv-body', sheet).innerHTML = '<p class="pv-gone">Could not load the piece: ' + esc(err.message) + '</p>';
    });
  });
  /* ---------- Release 6: special orders ---------- */
  var SO_TODO = 'salford.soTodo';
  function soCount(fresh) {
    var link = $('[data-so-count]');
    if (!link) return;
    var put = function (d) {
      var n = Number(d && d.total) || 0;
      link.textContent = 'Special orders' + (n ? ' · ' + n : '');
      link.title = n ? [d.price ? d.price + ' to price' : '', d.deposit ? d.deposit + ' deposits to collect' : '', d.ord ? d.ord + ' to order' : ''].filter(Boolean).join(', ') : '';
    };
    var c = null;
    try { c = JSON.parse(sessionStorage.getItem(SO_TODO) || 'null'); } catch (x) { c = null; }
    if (!fresh && c && Date.now() - c.t < 60000 && !/^\/admin\/special/.test(location.pathname)) { put(c.d); return; }
    api('GET', '/special/todo').then(function (d) { put(d); try { sessionStorage.setItem(SO_TODO, JSON.stringify({ t: Date.now(), d: d })); } catch (x) { /* ignore */ } }).catch(function () { /* the menu still works */ });
  }
  soCount(false);
  function soDone(m) { try { sessionStorage.removeItem(SO_TODO); } catch (x) { /* ignore */ } toast(m || 'Saved'); setTimeout(function () { location.reload(); }, 500); }
  function soFail(err) { toast(err.message, true); }
  /** Typed money: '1,250.5' → 1250.5 (NaN when empty or wrong). */
  function soNum(v) { var s = String(v == null ? '' : v).trim().replace(/,/g, ''); return s === '' ? NaN : Number(s); }
  function soLyd(n) { return (Math.round(n * 1000) / 1000).toLocaleString('en-US', { maximumFractionDigits: 3 }) + ' LYD'; }

  /* the price calculator and the totals, live */
  var quote = $('[data-so-quote]');
  if (quote) {
    var pct = Number(quote.getAttribute('data-pct')) || 65;
    var calcOf = function (fs) {
      var g = function (n) { var v = soNum(fs.querySelector('[name="' + n + '"]').value); return isFinite(v) && v > 0 ? v : 0; };
      var cost = g('supplier') * g('rate') + g('shipping'), step = g('round') || 1;
      var sugg = cost ? Math.ceil(cost * (1 + g('margin') / 100) / step - 1e-9) * step : 0;
      return { cost: cost, sugg: sugg, profit: sugg - cost };
    };
    var redraw = function () {
      var total = 0;
      $$('.so-calc', quote).forEach(function (fs) {
        var k = calcOf(fs);
        $('[data-cost]', fs).textContent = k.cost ? soLyd(k.cost) : '—';
        $('[data-sugg]', fs).textContent = k.sugg ? soLyd(k.sugg) : '—';
        $('[data-profit]', fs).textContent = k.sugg ? soLyd(k.profit) : '—';
        $('[data-use]', fs).disabled = !k.sugg;
        var p = soNum(fs.querySelector('[name="price"]').value);
        if (isFinite(p) && p > 0) total += p * (Number(fs.getAttribute('data-qty')) || 1);
      });
      var dep = Math.ceil(total * pct / 100 - 1e-9);
      var fee = soNum(quote.elements.fee.value);
      $('[data-total]', quote).textContent = soLyd(total);
      $('[data-dep]', quote).textContent = soLyd(dep);
      $('[data-rest]', quote).textContent = soLyd(Math.max(0, total - dep) + (isFinite(fee) ? fee : 0)) + (isFinite(fee) ? '' : ' + delivery');
    };
    quote.addEventListener('input', redraw);
    quote.addEventListener('change', redraw);
    quote.addEventListener('click', function (e) {
      var u = e.target.closest('[data-use]');
      if (!u) return;
      var fs = u.closest('.so-calc'), k = calcOf(fs);
      if (k.sugg) { fs.querySelector('[name="price"]').value = String(k.sugg); redraw(); }
    });
    redraw();
    quote.addEventListener('submit', function (e) {
      e.preventDefault();
      var items = $$('.so-calc', quote).map(function (fs) {
        var v = function (n) { return fs.querySelector('[name="' + n + '"]').value; };
        return { id: Number(fs.getAttribute('data-item')), price: v('price'), calc: { supplier: soNum(v('supplier')) || 0, currency: v('currency'), rate: soNum(v('rate')) || 0, shipping: soNum(v('shipping')) || 0, margin: soNum(v('margin')) || 0, round: Number(v('round')) || 1 } };
      });
      var f = quote.elements, btn = $('button[type="submit"]', quote);
      btn.disabled = true;
      api('POST', '/special/' + quote.getAttribute('data-so-quote') + '/quote', { items: items, fee: f.fee.value, days_min: Number(f.days_min.value), days_max: Number(f.days_max.value), note: f.note.value })
        .then(function () { soDone('Price saved. Now send it on WhatsApp.'); }, function (err) { btn.disabled = false; soFail(err); });
    });
  }

  /* one-tap actions: in stock / can't get it / close / refunded */
  function soAct(spec, bodyObj) {
    var p = spec.split(':');
    return api('POST', '/special/' + p[0] + '/' + p[1], bodyObj || {}).then(function () { soDone(); }, soFail);
  }
  document.addEventListener('click', function (e) {
    var a = e.target.closest('button[data-so-act]');
    if (a) { if (!a.hasAttribute('data-confirm') || confirm(a.getAttribute('data-confirm'))) soAct(a.getAttribute('data-so-act')); return; }
    var m = e.target.closest('[data-so-mark]');
    if (m) { var p = m.getAttribute('data-so-mark').split(':'); api('POST', '/special/' + p[0] + '/' + p[1]).then(function () { m.remove(); }).catch(soFail); return; }
    var n = e.target.closest('[data-so-next]');
    if (n) { n.disabled = true; api('POST', '/special/' + n.getAttribute('data-so-next') + '/next').then(function () { soDone('Moved on. Send her the update.'); }, function (err) { n.disabled = false; soFail(err); }); return; }
    var cp = e.target.closest('[data-so-copy]');
    if (cp) { var t = cp.getAttribute('data-so-copy'); (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(function () { toast('Link copied'); }, function () { prompt('Copy the link:', t); }); }
    var ap = e.target.closest('[data-so-addp]');
    if (ap) { var next = $$('[data-piece][hidden]')[0]; if (next) { next.hidden = false; $('select', next).focus(); } ap.hidden = !$$('[data-piece][hidden]').length; }
    var rm = e.target.closest('[data-so-rm]');
    if (rm) { var sec = rm.closest('[data-piece]'); sec.hidden = true; $$('input, select, textarea', sec).forEach(function (x) { if (x.type === 'file') x.value = ''; else if (x.name === 'qty') x.value = '1'; else x.value = ''; }); $('[data-so-addp]').hidden = false; }
  });
  $$('form[data-so-act]').forEach(function (f) {
    f.addEventListener('submit', function (e) { e.preventDefault(); if (confirm('Close this request as “We have it in stock”?')) soAct(f.getAttribute('data-so-act'), { link: f.elements.link.value }); });
  });
  var soForm = function (sel, path, msg) {
    $$('[' + sel + ']').forEach(function (f) {
      f.addEventListener('submit', function (e) {
        e.preventDefault();
        api('POST', '/special/' + f.getAttribute(sel) + '/' + path, formJSON(f)).then(function () { soDone(msg); }, soFail);
      });
    });
  };
  soForm('data-so-visit', 'visit', 'Visit time saved');
  soForm('data-so-after', 'after', 'Saved');
  $$('[data-so-deposit]').forEach(function (f) {
    f.addEventListener('submit', function (e) {
      e.preventDefault();
      if (!confirm('Mark the deposit as received? After this she can no longer cancel.')) return;
      api('POST', '/special/' + f.getAttribute('data-so-deposit') + '/deposit', formJSON(f)).then(function () { soDone('Deposit received'); }, soFail);
    });
  });
  $$('[data-so-issue]').forEach(function (s) {
    s.addEventListener('change', function () { api('POST', '/special/' + s.getAttribute('data-so-issue') + '/issue', { issue: s.value }).then(function () { soDone(); }, soFail); });
  });
  $$('[data-so-note]').forEach(function (t) {
    var last = t.value;
    t.addEventListener('blur', function () { if (t.value === last) return; api('POST', '/special/' + t.getAttribute('data-so-note') + '/note', { admin_note: t.value }).then(function () { last = t.value; toast('Note saved'); }, soFail); });
  });

  /* settings */
  var sset = $('[data-so-settings]');
  if (sset) sset.addEventListener('submit', function (e) {
    e.preventDefault();
    api('POST', '/special-settings', formJSON(sset)).then(function (d) { soDone(d.on ? 'Saved · special orders are ON' : 'Saved · special orders are off'); }, soFail);
  });

  /** A customer's photo for a special order: any size, made at most 1600 px and re-encoded (no location data). */
  function soShrink(file) {
    if (file.size > MAX_PHOTO) return Promise.reject(new Error('A photo is larger than 25 MB.'));
    return decode(file).then(function (src) {
      var r = Math.min(1, 1600 / Math.max(src.width, src.height)), c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(src.width * r)); c.height = Math.max(1, Math.round(src.height * r));
      c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
      if (src.close) src.close();
      return encode(c).then(function (b) { c.width = c.height = 0; if (!b || b.size > 3 * 1024 * 1024) throw new Error('A photo could not be made small enough.'); return b; });
    });
  }
  /* a request typed in by the team */
  var snew = $('[data-so-new]');
  if (snew) snew.addEventListener('submit', function (e) {
    e.preventDefault();
    var f = snew.elements, btn = $('button[type="submit"]', snew);
    var pieces = $$('[data-piece]', snew).filter(function (s) { return !s.hidden; });
    var data = { name: f.name.value, phone: f.phone.value, city: f.city.value, area: f.area.value, lang: f.lang.value, note: f.note.value, items: [] };
    var fd = new FormData(), chain = Promise.resolve();
    pieces.forEach(function (sec, i) {
      var v = function (n) { return sec.querySelector('[name="' + n + '"]').value; };
      data.items.push({ brand: v('brand'), link: v('link'), description: v('description'), color: v('color'), size: v('size'), qty: Number(v('qty')) || 0 });
      var files = Array.prototype.slice.call(sec.querySelector('[name="photos"]').files || []);
      if (files.length > 3) { chain = chain.then(function () { throw new Error('Piece ' + (i + 1) + ': up to 3 photos'); }); return; }
      files.forEach(function (file) {
        chain = chain.then(function () { return soShrink(file); }).then(function (b) { fd.append('p' + i, b, 'p.webp'); });
      });
    });
    btn.disabled = true; busy++;
    chain.then(function () {
      fd.append('data', JSON.stringify(data));
      return api('POST', '/special', undefined, fd);
    }).then(function (d) { busy--; location.href = '/admin/special/' + d.id; }, function (err) { busy--; btn.disabled = false; soFail(err); });
  });
})();
