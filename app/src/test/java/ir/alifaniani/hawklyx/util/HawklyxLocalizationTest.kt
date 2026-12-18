package ir.alifaniani.hawklyx.util

import ir.alifaniani.hawklyx.data.model.BrentPriceObservation
import ir.alifaniani.hawklyx.data.model.DataFreshnessStatus
import ir.alifaniani.hawklyx.widget.WidgetThemeResolver
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.util.Locale
import javax.xml.parsers.DocumentBuilderFactory

/**
 * Unit tests verifying English/Persian localization completeness, RTL/LTR mapping,
 * identifier preservation, Latin numerals discipline, and widget resource contracts.
 */
class HawklyxLocalizationTest {

    private fun loadStringMap(relativePath: String): Map<String, String> {
        val file = listOf(
            File(relativePath),
            File("app/$relativePath")
        ).firstOrNull { it.exists() }
        requireNotNull(file) { "String resource file not found: $relativePath" }
        val doc = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(file)
        val nodes = doc.getElementsByTagName("string")
        val map = mutableMapOf<String, String>()
        for (i in 0 until nodes.length) {
            val node = nodes.item(i)
            val name = node.attributes.getNamedItem("name").nodeValue
            map[name] = node.textContent
        }
        return map
    }

    @Test
    fun appLanguage_defaultsToEnglishAndHandlesPersianVariants() {
        assertEquals(AppLanguage.ENGLISH, AppLanguage.fromCode(null))
        assertEquals(AppLanguage.ENGLISH, AppLanguage.fromCode(""))
        assertEquals(AppLanguage.ENGLISH, AppLanguage.fromCode("en"))
        assertEquals(AppLanguage.ENGLISH, AppLanguage.fromCode("fr"))
        assertEquals(AppLanguage.PERSIAN, AppLanguage.fromCode("fa"))
        assertEquals(AppLanguage.PERSIAN, AppLanguage.fromCode("fa-IR"))
        assertEquals(AppLanguage.PERSIAN, AppLanguage.fromCode("FA"))
    }

    @Test
    fun appLanguage_toggleAndLayoutDirectionAreConsistent() {
        assertFalse(AppLanguage.ENGLISH.isRtl)
        assertTrue(AppLanguage.PERSIAN.isRtl)
        assertEquals(AppLanguage.PERSIAN, AppLanguage.ENGLISH.next())
        assertEquals(AppLanguage.ENGLISH, AppLanguage.PERSIAN.next())
    }

    @Test
    fun persianStrings_coverEveryEnglishStringKey() {
        val en = loadStringMap("src/main/res/values/strings.xml")
        val fa = loadStringMap("src/main/res/values-fa/strings.xml")

        val missingInFa = en.keys - fa.keys
        val extraInFa = fa.keys - en.keys
        assertTrue("Missing Persian translations: $missingInFa", missingInFa.isEmpty())
        assertTrue("Unexpected extra Persian keys: $extraInFa", extraInFa.isEmpty())
    }

    @Test
    fun persianStrings_preserveIdentifiersAndAvoidPersianNumerals() {
        val fa = loadStringMap("src/main/res/values-fa/strings.xml")
        assertEquals("HAWKLYX", fa["app_name"])
        assertEquals("USD / barrel", fa["unit_usd_bbl"])
        assertEquals("EN", fa["language_switch_label"])
        assertTrue("Brand name HAWKLYX must be preserved", fa["about_purpose_p1"]!!.contains("HAWKLYX"))
        assertTrue("BRENT symbol must be preserved", fa["instrument_brent_spot"]!!.contains("BRENT"))
        assertTrue("Cloudflare must be preserved", fa["about_architecture_p2"]!!.contains("Cloudflare"))
        assertTrue("Portfolio must be preserved", fa["about_links_desc"]!!.contains("Portfolio"))
        assertTrue("GitHub must be preserved", fa["about_links_desc"]!!.contains("GitHub"))

        val persianDigits = ('\u06F0'..'\u06F9').toSet() + ('\u0660'..'\u0669').toSet()
        for ((key, value) in fa) {
            assertFalse(
                "String '$key' must not contain Persian/Arabic-Indic numerals: $value",
                value.any { it in persianDigits }
            )
        }
    }

    @Test
    fun persianStrings_matchEnglishFormatPlaceholders() {
        val en = loadStringMap("src/main/res/values/strings.xml")
        val fa = loadStringMap("src/main/res/values-fa/strings.xml")
        val placeholderRegex = Regex("""%\d+\$[sd]""")

        for ((key, enValue) in en) {
            val faValue = fa[key]!!
            val enPlaceholders = placeholderRegex.findAll(enValue).map { it.value }.sorted().toList()
            val faPlaceholders = placeholderRegex.findAll(faValue).map { it.value }.sorted().toList()
            assertEquals("Format placeholders mismatch for key '$key'", enPlaceholders, faPlaceholders)
        }
    }

    @Test
    fun widgetThemeResolver_providesNonZeroLocalizedStringResourcesForEveryState() {
        val obs = BrentPriceObservation(
            price = 90.44,
            formatted = "$90.44",
            asOf = "2026-12-18T21:15:11Z",
            fetchedAt = "2026-12-18T21:15:17Z"
        )
        val states = listOf(
            DataFreshnessStatus.FRESH to true,
            DataFreshnessStatus.STALE to true,
            DataFreshnessStatus.MARKET_CLOSED to false,
            DataFreshnessStatus.PROVIDER_UNAVAILABLE to true,
            DataFreshnessStatus.QUOTA_EXHAUSTED to true,
            DataFreshnessStatus.NO_DATA to true
        )
        for ((status, isOpen) in states) {
            val theme = WidgetThemeResolver.resolve(
                status = status,
                observation = if (status == DataFreshnessStatus.NO_DATA) null else obs,
                isMarketOpen = isOpen,
                isRefreshing = false
            )
            assertTrue(theme.badgeTextRes != 0)
            assertTrue(theme.statusMessageRes != 0)
            assertTrue(theme.cadencePillTextRes != 0)
        }
    }

    @Test
    fun timeUtils_alwaysEmitsLatinDigitsEvenUnderPersianDefaultLocale() {
        val previous = Locale.getDefault()
        try {
            Locale.setDefault(Locale.forLanguageTag("fa-IR"))
            val formatted = HawklyxTimeUtils.formatIsoToLocalTime(
                "2026-12-18T21:15:11Z",
                java.time.ZoneId.of("UTC")
            )
            assertEquals("21:15:11", formatted)
        } finally {
            Locale.setDefault(previous)
        }
    }
}

