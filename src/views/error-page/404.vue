<template>
  <div class="error">
    <div class="error-content">
      <h1>404</h1>
      <h2>{{ $t('errorPage.pageNotFound') }}</h2>
      <p>{{ $t('errorPage.pageNotFoundError') }}</p>
      <router-link to="/" class="back-home">{{ $t('errorPage.backToHome') }}</router-link>
    </div>
  </div>
</template>

<script>
export default {
  setup() {
    return {}
  },
}
</script>

<style lang="less" scoped>
.error {
  .error-content {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
  }
}
</style>
