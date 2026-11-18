import { describe, expect, it } from 'bun:test'
import { resolveIntegrationDelegationPolicy } from '../delegationPolicy.js'

describe('integration delegation task policy', () => {
  it.each([undefined, true, false])('cannot loosen a disabled kernel setting with %s', requested => {
    expect(resolveIntegrationDelegationPolicy(false, requested)).toEqual({
      policyVersion: 1, ...(requested === undefined ? {} : { requested }),
      effective: false, source: 'kernel_setting',
    })
  })

  it.each([undefined, true])('allows a session to tighten kernel setting %s', kernelSetting => {
    expect(resolveIntegrationDelegationPolicy(kernelSetting, false)).toEqual({
      policyVersion: 1, requested: false, effective: false, source: 'session_policy',
    })
  })

  it('inherits the kernel without inventing a requested value', () => {
    expect(resolveIntegrationDelegationPolicy(undefined, undefined)).toEqual({
      policyVersion: 1, effective: true, source: 'default',
    })
    expect(resolveIntegrationDelegationPolicy(true, undefined)).toEqual({
      policyVersion: 1, effective: true, source: 'kernel_setting',
    })
    expect(resolveIntegrationDelegationPolicy(undefined, true)).toEqual({
      policyVersion: 1, requested: true, effective: true, source: 'session_policy',
    })
    expect(resolveIntegrationDelegationPolicy(true, true)).toEqual({
      policyVersion: 1, requested: true, effective: true, source: 'session_policy',
    })
  })
})
