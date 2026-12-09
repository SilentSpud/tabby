export interface AuthenticationFailure {
    partialSuccess?: boolean
    remainingMethods: string[]
}

export interface AuthenticationPlan<T> {
    remainingMethods: T[]
    allowedMethods: string[]
}

export function selectNextAuthMethod<T> (
    remainingMethods: readonly T[],
    allowedMethods: readonly string[],
    getAuthType: (method: T) => string,
): T|undefined {
    if (!allowedMethods.length) {
        return remainingMethods[0]
    }
    return remainingMethods.find(method => allowedMethods.includes(getAuthType(method)))
}

/**
 * Narrows the plan to what the server still allows. `createFallback` may add a method the plan lacks
 * for each allowed type: after a partial success (the next factor), or after a rejected password
 * where the server also takes keyboard-interactive (PAM can only ask follow-up questions there).
 */
export function updateAuthPlanAfterFailure<T> (
    remainingMethods: readonly T[],
    failure: AuthenticationFailure,
    getAuthType: (method: T) => string,
    createFallback: (authType: string, partialSuccess: boolean) => T|null,
): AuthenticationPlan<T> {
    const updatedRemainingMethods = [...remainingMethods]
    const updatedAllowedMethods = [...failure.remainingMethods]

    for (const authType of updatedAllowedMethods) {
        if (!updatedRemainingMethods.some(method => getAuthType(method) === authType)) {
            const fallback = createFallback(authType, !!failure.partialSuccess)
            if (fallback) {
                updatedRemainingMethods.push(fallback)
            }
        }
    }

    return {
        remainingMethods: updatedRemainingMethods,
        allowedMethods: updatedAllowedMethods,
    }
}
