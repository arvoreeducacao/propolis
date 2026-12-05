import { Icon, type IconName, Logo } from '../components/icons.js'
import { useI18n } from '../i18n.js'

export function SignInPage() {
  const { t } = useI18n()
  const items: { icon: IconName; title: Parameters<typeof t>[0]; text: Parameters<typeof t>[0] }[] = [
    { icon: 'chat', title: 'signin.p1.title', text: 'signin.p1.text' },
    { icon: 'paper-plane', title: 'signin.p2.title', text: 'signin.p2.text' },
    { icon: 'at', title: 'signin.p3.title', text: 'signin.p3.text' },
    { icon: 'user-circle', title: 'signin.p4.title', text: 'signin.p4.text' },
  ]
  return (
    <div className="signin">
      <div className="signin-card">
        <div className="signin-brand">
          <Logo size={26} />
          {t('app.name')}
        </div>
        <div>
          <h1>{t('signin.title')}</h1>
          <p className="lede">{t('signin.lede')}</p>
        </div>
        <a className="signin-button" href="/auth/slack/start">
          <Icon name="slack" size={19} />
          {t('signin.button')}
        </a>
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
      </div>
    </div>
  )
}
