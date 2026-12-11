const steps = ['创建账户', '配置渠道', '测试并启用'] as const

export function OnboardingSteps({
  current,
}: {
  current: (typeof steps)[number]
}) {
  return (
    <ol
      aria-label='接入上游步骤'
      className='mb-3 grid grid-cols-3 gap-2 text-left'
    >
      {steps.map((step, index) => (
        <li
          key={step}
          aria-current={step === current ? 'step' : undefined}
          className='border-t-2 pt-2 aria-[current=step]:border-primary aria-[current=step]:font-semibold aria-[current=step]:text-foreground'
        >
          {index + 1}. {step}
        </li>
      ))}
    </ol>
  )
}
