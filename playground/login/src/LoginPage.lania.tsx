import {
  defineComponent,
  onCleanup,
  onMount,
  useFormValue,
} from '@lania-v/runtime';
import { computed, watch } from '@lania-v/runtime/reactivity';
import { Case, Default, Switch, When } from '@lania-v/runtime/advanced';
import { reactive } from '@lania-v/runtime/internal';
import {
  ApiError,
  type AuthSession,
  forgotPassword,
  getSession,
  login,
  logout,
  register,
} from './api';
import {
  readRememberedAccount,
  writeRememberedAccount,
  writeSignedUpAccount,
} from './login-storage';
import ProfilePage from './views/ProfilePage.lania.tsx';

type AuthMode = 'login' | 'register' | 'forgot';
type FormStatus = 'idle' | 'submitting' | 'success' | 'error';
type Role = 'member' | 'admin';

const ACCOUNT_MIN_LENGTH = 3;
const PASSWORD_MIN_LENGTH = 6;

const describeError = (error: unknown): string => {
  if (error instanceof ApiError) return error.message;
  return error instanceof Error ? error.message : '请求失败，请稍后重试';
};

export default defineComponent(function LoginPage() {
  const rememberedAccount = readRememberedAccount();

  // 表单是一份整体状态，用 atom 按字段路径精确订阅；直接裸读写（Vue 风格）。
  const form = reactive({
    mode: 'login' as AuthMode,
    account: rememberedAccount,
    password: '',
    // 忘记密码时使用：新密码 + 二次确认。
    newPassword: '',
    confirmPassword: '',
    role: 'member' as Role,
    remember: rememberedAccount.length > 0,
    passwordVisible: false,
    status: 'idle' as FormStatus,
    message: '',
    accountTouched: false,
    passwordTouched: false,
  });

  // 登录态：初始值取本地缓存，刷新页面后先按已登录渲染，再由 /auth/me 校验。
  const session = reactive<{ current: AuthSession | null }>({
    current: getSession(),
  });

  // 让宿主元素参与原生表单提交：<form> 里提交时会带上当前账号。
  useFormValue(() => form.account);

  const isRegister = computed(() => form.mode === 'register');
  const isForgot = computed(() => form.mode === 'forgot');
  const needsPassword = computed(() => !isForgot.value);
  const submitting = computed(() => form.status === 'submitting');
  const accountMissing = computed(
    () => form.account.trim().length < ACCOUNT_MIN_LENGTH
  );
  const passwordMissing = computed(
    () => form.password.length < PASSWORD_MIN_LENGTH
  );
  const newPasswordMissing = computed(
    () => form.newPassword.length < PASSWORD_MIN_LENGTH
  );
  const confirmMismatch = computed(
    () =>
      form.confirmPassword.length > 0 &&
      form.confirmPassword !== form.newPassword
  );
  const canSubmit = computed(() => {
    if (submitting.value || accountMissing.value) return false;
    if (isForgot.value) {
      return (
        !newPasswordMissing.value && form.confirmPassword === form.newPassword
      );
    }
    return !passwordMissing.value;
  });
  const accountInvalid = computed(
    () => form.accountTouched && accountMissing.value
  );
  const passwordInvalid = computed(
    () => form.passwordTouched && needsPassword.value && passwordMissing.value
  );

  const resetStatus = () => {
    if (form.status !== 'idle') {
      form.status = 'idle';
      form.message = '';
    }
  };

  const setMode = (mode: AuthMode) => {
    if (form.mode === mode) return;
    Object.assign(form, {
      mode,
      role: 'member',
      newPassword: '',
      confirmPassword: '',
      accountTouched: false,
      passwordTouched: false,
      status: 'idle',
      message: '',
    });
  };

  const onSubmit = async () => {
    form.accountTouched = true;
    form.passwordTouched = true;
    if (!canSubmit.value) return;

    const account = form.account.trim();
    const password = form.password;
    const mode = form.mode;

    form.status = 'submitting';
    form.message = '';

    try {
      if (mode === 'register') {
        const created = await register({
          username: account,
          password,
          role: form.role,
        });
        writeSignedUpAccount(created.username);
        // 注册成功回到登录态并预填账号，避免用户再手动输入。
        Object.assign(form, {
          mode: 'login',
          account: created.username,
          password: '',
          passwordTouched: false,
          status: 'success',
          message: `注册成功，请使用账号 ${created.username} 登录。`,
        });
        return;
      }

      if (mode === 'forgot') {
        const message = await forgotPassword({
          username: account,
          newPassword: form.newPassword,
        });
        // 重置成功：回到登录态，密码留空由用户输入新密码。
        writeRememberedAccount(account);
        Object.assign(form, {
          mode: 'login',
          password: '',
          newPassword: '',
          confirmPassword: '',
          remember: true,
          passwordTouched: false,
          status: 'success',
          message: `${message}（账号 ${account}）`,
        });
        return;
      }

      const next = await login({ username: account, password });
      writeRememberedAccount(form.remember ? account : '');
      writeSignedUpAccount('');
      form.status = 'success';
      form.message = `欢迎回来，${next.username}。`;
      session.current = next;
    } catch (error) {
      form.status = 'error';
      form.message = describeError(error);
      // 后端在 token 过期时也会返回 401：只有已登录状态才需要清会话。
      if (
        error instanceof ApiError &&
        error.status === 401 &&
        session.current !== null
      ) {
        signOut();
      }
    }
  };

  const signOut = () => {
    logout();
    session.current = null;
    Object.assign(form, {
      mode: 'login',
      password: '',
      newPassword: '',
      confirmPassword: '',
      status: 'idle',
      message: '',
      accountTouched: false,
      passwordTouched: false,
    });
  };

  const headline = computed(() => {
    if (form.mode === 'forgot') return '重置密码';
    return form.mode === 'register' ? '创建账号' : '欢迎回来';
  });

  const summary = computed(() => {
    if (form.mode === 'forgot')
      return '输入账号并设置新密码，重置后旧会话会失效。';
    return form.mode === 'register'
      ? '注册成功即可登录，查看真实接口返回的用户信息。'
      : '登录后继续查看编译产物与运行时演示。';
  });

  const submitLabel = computed(() => {
    if (submitting.value) {
      if (form.mode === 'forgot') return '正在重置…';
      return form.mode === 'register' ? '正在注册…' : '正在登录…';
    }
    if (form.mode === 'forgot') return '重 置 密 码';
    return form.mode === 'register' ? '注 册' : '登 录';
  });

  onMount(() => {
    console.log('[login] mounted', {
      authenticated: session.current !== null,
    });
  });

  // 只在状态真正变化时打点：getter 形式的 watch 会精确追踪 form.status 这一条路径，
  // 写输入框（其它字段）不会触发。
  watch(
    () => form.status,
    (current, previous) => {
      console.log('[login] status', previous, '->', current);
    }
  );

  onCleanup(() => {
    console.log('[login] unmounted');
  });

  return (
    <section className="card" data-debug="login-page">
      <div className="brand">
        <span className="brand-mark"></span>
        <span className="brand-text">
          <span className="brand-name">lania-v</span>
          <span className="brand-tag">
            编译优先的细粒度 Web Components 框架
          </span>
        </span>
      </div>

      <When value={session.current !== null}>
        <ProfilePage signedOut={() => signOut()} />
      </When>

      <When value={session.current === null}>
        <div className="headline">
          <h1>{headline.value}</h1>
          <p>{summary.value}</p>
        </div>

        <div className="tabs" role="tablist">
          <button
            className={['tab', { 'is-active': form.mode === 'login' }]}
            type="button"
            role="tab"
            aria-selected={form.mode === 'login'}
            onClick={() => setMode('login')}
          >
            登录
          </button>
          <button
            className={['tab', { 'is-active': isRegister.value }]}
            type="button"
            role="tab"
            aria-selected={isRegister.value}
            onClick={() => setMode('register')}
          >
            注册
          </button>
        </div>

        <label className="field">
          <span className="field-label">账号</span>
          <span class={['control', { 'is-invalid': accountInvalid.value }]}>
            <input
              className="input"
              type="text"
              name="username"
              autocomplete="username"
              placeholder={
                isRegister.value ? '3-20 位账号，如 alice01' : '请输入账号'
              }
              model={{
                source: {
                  get: () => form.account,
                  set: (value) => {
                    form.account = String(value ?? '');
                    resetStatus();
                  },
                },
              }}
              onBlur={() => (form.accountTouched = true)}
              onKeyDown={{ handler: onSubmit, modifiers: { enter: true } }}
            />
          </span>
          <When value={accountInvalid.value}>
            <p className="hint">账号至少需要 {ACCOUNT_MIN_LENGTH} 个字符。</p>
          </When>
        </label>

        <When value={needsPassword.value}>
          <label className="field">
            <span className="field-label">密码</span>
            <span class={['control', { 'is-invalid': passwordInvalid.value }]}>
              <input
                className="input"
                type={form.passwordVisible ? 'text' : 'password'}
                name="password"
                autocomplete={
                  isRegister.value ? 'new-password' : 'current-password'
                }
                placeholder={isRegister.value ? '至少 6 位密码' : '请输入密码'}
                model={{
                  source: {
                    get: () => form.password,
                    set: (value) => {
                      form.password = String(value ?? '');
                      resetStatus();
                    },
                  },
                }}
                onBlur={() => (form.passwordTouched = true)}
                onKeyDown={{ handler: onSubmit, modifiers: { enter: true } }}
              />
              <button
                className="toggle"
                type="button"
                aria-pressed={form.passwordVisible}
                onClick={() => (form.passwordVisible = !form.passwordVisible)}
              >
                {form.passwordVisible ? '隐藏' : '显示'}
              </button>
            </span>
            <When value={passwordInvalid.value}>
              <p className="hint">密码至少需要 {PASSWORD_MIN_LENGTH} 位。</p>
            </When>
          </label>
        </When>

        <When value={isForgot.value}>
          <label className="field">
            <span className="field-label">新密码</span>
            <span class="control">
              <input
                className="input"
                type={form.passwordVisible ? 'text' : 'password'}
                name="newPassword"
                autocomplete="new-password"
                placeholder="至少 6 位新密码"
                model={{
                  source: {
                    get: () => form.newPassword,
                    set: (value) => {
                      form.newPassword = String(value ?? '');
                      resetStatus();
                    },
                  },
                }}
                onKeyDown={{ handler: onSubmit, modifiers: { enter: true } }}
              />
              <button
                className="toggle"
                type="button"
                aria-pressed={form.passwordVisible}
                onClick={() => (form.passwordVisible = !form.passwordVisible)}
              >
                {form.passwordVisible ? '隐藏' : '显示'}
              </button>
            </span>
            <When
              value={form.newPassword.length > 0 && newPasswordMissing.value}
            >
              <p className="hint">新密码至少需要 {PASSWORD_MIN_LENGTH} 位。</p>
            </When>
          </label>

          <label className="field">
            <span className="field-label">确认新密码</span>
            <span class={['control', { 'is-invalid': confirmMismatch.value }]}>
              <input
                className="input"
                type={form.passwordVisible ? 'text' : 'password'}
                name="confirmPassword"
                autocomplete="new-password"
                placeholder="再次输入新密码"
                model={{
                  source: {
                    get: () => form.confirmPassword,
                    set: (value) => {
                      form.confirmPassword = String(value ?? '');
                      resetStatus();
                    },
                  },
                }}
                onKeyDown={{ handler: onSubmit, modifiers: { enter: true } }}
              />
            </span>
            <When value={confirmMismatch.value}>
              <p className="hint">两次输入的密码不一致。</p>
            </When>
          </label>
        </When>

        <When value={isRegister.value}>
          <label className="field">
            <span className="field-label">角色</span>
            <span className="control">
              <select
                className="input"
                name="role"
                model={{
                  source: {
                    get: () => form.role,
                    set: (value) => {
                      form.role = value === 'admin' ? 'admin' : 'member';
                      resetStatus();
                    },
                  },
                }}
              >
                <option value="member">普通用户（member）</option>
                <option value="admin">管理员（admin）</option>
              </select>
            </span>
          </label>
        </When>

        <div className="options">
          <label className="remember">
            <input
              type="checkbox"
              model={{
                prop: 'checked',
                source: {
                  get: () => form.remember,
                  set: (value) => (form.remember = value === true),
                },
              }}
            />
            <span>记住账号</span>
          </label>
          <When value={!isForgot.value}>
            <button
              className="link"
              type="button"
              onClick={() => setMode('forgot')}
            >
              忘记密码？
            </button>
          </When>
        </div>

        <button
          className="submit"
          type="button"
          disabled={!canSubmit.value}
          onClick={() => void onSubmit()}
        >
          <When value={submitting.value}>
            <span className="spinner"></span>
          </When>
          <span>{submitLabel.value}</span>
        </button>

        <p className="switch-line">
          <Switch value={form.mode}>
            <Case when="register">
              <span>已有账号？</span>
              <button
                className="link"
                type="button"
                onClick={() => setMode('login')}
              >
                直接登录
              </button>
            </Case>
            <Case when="forgot">
              <span>想起密码了？</span>
              <button
                className="link"
                type="button"
                onClick={() => setMode('login')}
              >
                返回登录
              </button>
            </Case>
            <Default>
              <span>还没有账号？</span>
              <button
                className="link"
                type="button"
                onClick={() => setMode('register')}
              >
                立即注册
              </button>
            </Default>
          </Switch>
        </p>

        <When value={form.status === 'success'}>
          <div className="banner" role="status">
            <span className="banner-check">✓</span>
            <span>{form.message}</span>
          </div>
        </When>

        <When value={form.status === 'error'}>
          <div className="banner banner-error" role="alert">
            <span className="banner-check">!</span>
            <span>{form.message}</span>
          </div>
        </When>
      </When>
    </section>
  );
});
