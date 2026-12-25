import { useQuery } from '@tanstack/react-query'
import { authApi } from '@/api'
import { Button } from '@gateway/console-ui/ui/button'
import { Separator } from '@gateway/console-ui/ui/separator'

function GitHubIcon() {
  return (
    <svg aria-hidden='true' viewBox='0 0 24 24' className='size-4 fill-current'>
      <path d='M12 .5a12 12 0 0 0-3.79 23.39c.6.11.82-.26.82-.58v-2.02c-3.34.73-4.04-1.61-4.04-1.61a3.18 3.18 0 0 0-1.33-1.76c-1.09-.74.08-.73.08-.73a2.52 2.52 0 0 1 1.84 1.24 2.56 2.56 0 0 0 3.5 1 2.56 2.56 0 0 1 .76-1.61c-2.67-.3-5.47-1.33-5.47-5.93a4.64 4.64 0 0 1 1.24-3.22 4.3 4.3 0 0 1 .12-3.18s1-.32 3.3 1.23a11.38 11.38 0 0 1 6 0c2.28-1.55 3.28-1.23 3.28-1.23a4.3 4.3 0 0 1 .12 3.18 4.64 4.64 0 0 1 1.24 3.22c0 4.61-2.81 5.63-5.48 5.92a2.87 2.87 0 0 1 .82 2.22v3.29c0 .32.22.69.83.57A12 12 0 0 0 12 .5Z' />
    </svg>
  )
}

function GoogleIcon() {
  return (
    <svg aria-hidden='true' viewBox='0 0 24 24' className='size-4'>
      <path
        fill='#4285F4'
        d='M23.49 12.27c0-.79-.07-1.55-.2-2.27H12v4.3h6.45a5.52 5.52 0 0 1-2.39 3.62v3h3.87c2.26-2.08 3.56-5.15 3.56-8.65Z'
      />
      <path
        fill='#34A853'
        d='M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.87-3c-1.07.72-2.44 1.15-4.06 1.15-3.12 0-5.76-2.11-6.71-4.95H1.3v3.09A12 12 0 0 0 12 24Z'
      />
      <path
        fill='#FBBC05'
        d='M5.29 14.29A7.2 7.2 0 0 1 4.91 12c0-.79.14-1.56.38-2.29V6.62H1.3a12 12 0 0 0 0 10.76l3.99-3.09Z'
      />
      <path
        fill='#EA4335'
        d='M12 4.76c1.76 0 3.34.61 4.59 1.79l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.3 6.62l3.99 3.09c.95-2.84 3.59-4.95 6.71-4.95Z'
      />
    </svg>
  )
}

type OAuthButtonsProps = {
  returnTo?: string
  referralCode?: string
}

export function OAuthButtons({ returnTo, referralCode }: OAuthButtonsProps) {
  const providersQuery = useQuery({
    queryKey: ['oauth-providers'],
    queryFn: () => authApi.getOAuthProviders(),
    staleTime: 60_000,
  })

  const githubEnabled = Boolean(providersQuery.data?.github)
  const googleEnabled = Boolean(providersQuery.data?.google)

  if (!githubEnabled && !googleEnabled) return null

  return (
    <div className='space-y-3'>
      <div className='grid gap-2'>
        {githubEnabled && (
          <Button variant='outline' className='w-full gap-2' asChild>
            <a
              href={authApi.oauthStartUrl('github', {
                returnTo,
                referralCode,
              })}
            >
              <GitHubIcon />
              Continue with GitHub
            </a>
          </Button>
        )}
        {googleEnabled && (
          <Button variant='outline' className='w-full gap-2' asChild>
            <a
              href={authApi.oauthStartUrl('google', {
                returnTo,
                referralCode,
              })}
            >
              <GoogleIcon />
              Continue with Google
            </a>
          </Button>
        )}
      </div>
      <div className='relative flex items-center justify-center'>
        <Separator />
        <span className='bg-card px-2 text-xs whitespace-nowrap text-muted-foreground'>
          或使用邮箱继续
        </span>
        <Separator />
      </div>
    </div>
  )
}
