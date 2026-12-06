import { useEffect, useState } from 'react'
import { Icon, type IconName, Logo } from '../components/icons.js'
import { useI18n } from '../i18n.js'

interface Providers {
  slack: boolean
  google: boolean
}

export const NEXT_PAGE_KEY = 'propolis-next'

function rememberPage() {
  const page = `${window.location.pathname}${window.location.search}`
  try {
    if (page !== '/') sessionStorage.setItem(NEXT_PAGE_KEY, page)
  } catch {
    return
  }
}

export function SignInPage() {
  const { t } = useI18n()
  const [providers, setProviders] = useState<Providers | undefined>()
  useEffect(() => {
    fetch('/auth/providers')
      .then((response) => response.json() as Promise<Providers>)
      .then(setProviders)
      .catch(() => setProviders({ slack: true, google: false }))
  }, [])
  const items: { icon: IconName; title: Parameters<typeof t>[0]; text: Parameters<typeof t>[0] }[] = [
    { icon: 'chat', title: 'signin.p1.title', text: 'signin.p1.text' },
    { icon: 'paper-plane', title: 'signin.p2.title', text: 'signin.p2.text' },
    { icon: 'at', title: 'signin.p3.title', text: 'signin.p3.text' },
    { icon: 'user-circle', title: 'signin.p4.title', text: 'signin.p4.text' },
  ]
  if (!providers) return <div className="signin" />
  const slackOnly = providers.slack && !providers.google
  return (
    <div className="signin">
      <div className="signin-card">
        <div className="signin-brand">
          <Logo size={26} />
          {t('app.name')}
        </div>
        <div>
          <h1>{slackOnly ? t('signin.title') : t('signin.googleTitle')}</h1>
          <p className="lede">{slackOnly ? t('signin.lede') : t('signin.googleLede')}</p>
        </div>
        {providers.google && (
          <a className="signin-button" href="/auth/google/start" onClick={rememberPage}>
            <Icon name="google" size={18} />
            {t('signin.googleButton')}
          </a>
        )}
        {providers.slack && (
          <a className="signin-button" href="/auth/slack/start" onClick={rememberPage}>
            <Icon name="slack-logo" size={18} />
            {t('signin.button')}
          </a>
        )}
        {slackOnly && (
          <>
            <div className="permissions">
              <div className="label">{t('signin.permissions')}</div>
              {items.map((item) => (
                <div className="permission" key={item.title}>
                  <Icon name={item.icon} size={16} />
                  <span>
                    <b>{t(item.title)}</b> {t(item.text)}
                  </span>
                </div>
              ))}
            </div>
            <div className="signin-foot">{t('signin.foot')}</div>
          </>
        )}
      </div>
    </div>
  )
}
