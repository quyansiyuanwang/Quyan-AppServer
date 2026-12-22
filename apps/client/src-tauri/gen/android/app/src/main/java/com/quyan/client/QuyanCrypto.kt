package com.quyan.client

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

object QuyanCrypto {
  private const val KEY_ALIAS = "quyan-client-session"
  private const val GCM_TAG_BITS = 128
  private const val GCM_IV_BYTES = 12

  @JvmStatic
  fun quyanCrypt(mode: Int, input: ByteArray): ByteArray {
    val key = loadOrCreateKey()
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    return if (mode == 1) {
      cipher.init(Cipher.ENCRYPT_MODE, key)
      cipher.iv + cipher.doFinal(input)
    } else {
      require(input.size > GCM_IV_BYTES) { "Invalid encrypted session" }
      val iv = input.copyOfRange(0, GCM_IV_BYTES)
      cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_BITS, iv))
      cipher.doFinal(input, GCM_IV_BYTES, input.size - GCM_IV_BYTES)
    }
  }

  private fun loadOrCreateKey(): SecretKey {
    val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    if (keyStore.containsAlias(KEY_ALIAS)) {
      return keyStore.getKey(KEY_ALIAS, null) as SecretKey
    }
    return KeyGenerator.getInstance("AES", "AndroidKeyStore").apply {
      init(
        KeyGenParameterSpec.Builder(
          KEY_ALIAS,
          KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
          .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
          .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
          .setRandomizedEncryptionRequired(true)
          .build(),
      )
    }.generateKey()
  }
}
