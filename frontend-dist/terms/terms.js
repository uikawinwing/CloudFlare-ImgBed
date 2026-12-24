const registration = new URLSearchParams(location.search).get('register');
if (registration && /^[a-f0-9]{64}$/.test(registration)) {
  const form = document.querySelector('#register-form');
  const checkbox = document.querySelector('#accept-terms');
  const status = document.querySelector('#registration-status');
  const button = form.querySelector('button');
  document.querySelector('#registration-intro').hidden = false;
  form.hidden = false;

  function setStatus(message, error = false) {
    status.textContent = message;
    status.classList.toggle('is-error', error);
  }

  checkbox.addEventListener('change', () => {
    if (checkbox.checked && checkbox.hasAttribute('aria-invalid')) {
      checkbox.removeAttribute('aria-invalid');
      checkbox.removeAttribute('aria-describedby');
      setStatus('');
    }
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (button.disabled) return;
    if (!checkbox.checked) {
      setStatus('请先勾选同意使用条款。', true);
      checkbox.setAttribute('aria-invalid', 'true');
      checkbox.setAttribute('aria-describedby', status.id);
      checkbox.focus();
      return;
    }

    button.disabled = true;
    setStatus('正在创建账号…');
    try {
      const response = await fetch('/api/auth/discord/register', {
        method: 'POST', headers: { 'X-ImgBed-Accept-Terms': form.dataset.termsVersion, 'X-ImgBed-Registration': registration },
      });
      if (!(response.headers.get('Content-Type') || '').includes('application/json')) throw new Error();
      const result = await response.json();
      if (response.ok) {
        location.replace(result.returnTo);
        return;
      }
      setStatus(result.error, true);
      if (response.status === 410) return;
    } catch {
      setStatus('暂时无法完成注册。请重试或返回登录。', true);
    }
    button.disabled = false;
  });
}
